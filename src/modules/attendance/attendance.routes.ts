import { Router } from 'express';
import type { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/error.js';
import { Attendance } from '../../models/Attendance.js';
import { Patient } from '../../models/Patient.js';
import { Zone } from '../../models/Zone.js';
import { User } from '../../models/User.js';
import { reverseGeocode } from '../../services/geocode.js';
import { LivenessSession } from '../../models/LivenessSession.js';
import { createLivenessSession, getLivenessResult, livenessCredentials } from '../../services/aws.js';
import { checkLiveness, compareFaces, faceProvider, NoFaceError } from '../../services/faces.js';
import { dayKey, distanceMeters } from '../../utils/geo.js';
import { idParams } from '../../utils/objectId.js';
import { escapeRegex, pageResult } from '../../utils/pagination.js';
import { addressQuery, listAttendanceQuery, livenessSchema, markSchema } from './attendance.schemas.js';

export const attendanceRouter = Router();
attendanceRouter.use(requireAuth);

const bytes = (base64: string) => Buffer.from(base64, 'base64');
const toDataUrl = (base64: string) => `data:image/${base64.startsWith('iVBOR') ? 'png' : 'jpeg'};base64,${base64}`;
const round = (n: number, places = 2) => Math.round(n * 10 ** places) / 10 ** places;

// ---- For the mobile app ----

/** The limits the server applies, so the app can warn early (the server checks again on submit). */
attendanceRouter.get('/rules', (_req, res) => {
  // livenessSession: true means the app must run the AWS Face Liveness video check (and send its session id) instead of taking a photo.
  res.json({ radiusMeters: env.ATTENDANCE_RADIUS_METERS, minMatch: env.ATTENDANCE_MIN_MATCH, minLiveness: env.ATTENDANCE_MIN_LIVENESS, livenessSession: faceProvider === 'aws' });
});

/** The street address of a position, shown on the camera screen before the photo is taken. */
attendanceRouter.get('/address', async (req, res) => {
  const { latitude, longitude } = addressQuery.parse(req.query);
  res.json({ address: await reverseGeocode(latitude, longitude) });
});

/** The zone the employee's attendance goes to (only an employee with no assigned patients uses it), and whether it is already marked today. */
const zoneOf = async (zoneName: string) => (zoneName ? Zone.findOne({ name: zoneName, status: 'Active' }).collation({ locale: 'en', strength: 2 }) : null);

attendanceRouter.get('/my-zone', async (req, res) => {
  const employeeId = req.auth!.user._id;
  const [patients, me] = await Promise.all([Patient.countDocuments({ assignedEmployees: employeeId }), User.findById(employeeId).select('zone')]);
  const zone = await zoneOf(me?.zone ?? '');
  const markedToday = zone ? Boolean(await Attendance.exists({ employee: employeeId, zone: zone._id, date: dayKey(), status: 'Present' })) : false;
  res.json({
    hasPatients: patients > 0, // with patients, attendance is marked at the patients instead
    zone: zone ? { id: zone.id as string, name: zone.name, address: zone.address, latitude: zone.latitude, longitude: zone.longitude } : null,
    zoneName: me?.zone ?? '',
    attendanceToday: markedToday,
  });
});

/**
 * Starts an AWS Face Liveness check for the signed-in employee: a session id plus short-lived credentials that can only stream the
 * liveness video. The app opens the /liveness page in a WebView with these, then sends the session id when it marks attendance.
 */
attendanceRouter.post('/liveness-session', async (req, res) => {
  if (faceProvider !== 'aws') throw new HttpError(409, 'The live face check is not used on this server');
  const employeeId = req.auth!.user._id;
  const me = await User.findById(employeeId).select('faceRegisteredAt');
  if (!me?.faceRegisteredAt) throw new HttpError(409, 'Register your face first');
  const [sessionId, credentials] = await Promise.all([createLivenessSession(), livenessCredentials()]);
  await LivenessSession.create({ sessionId, employee: employeeId });
  res.status(201).json({ sessionId, region: env.AWS_REGION, credentials });
});

/** Is the face in this photo a live person? Used by the camera screen while it waits for a good frame. Nothing is saved. */
attendanceRouter.post('/liveness', async (req, res) => {
  const { image } = livenessSchema.parse(req.body);
  try {
    res.json(await checkLiveness(bytes(image)));
  } catch (e) {
    if (e instanceof NoFaceError) return void res.json({ live: false, score: null, reason: 'No face found' });
    throw e;
  }
});

/**
 * Marks attendance at a patient: the employee must be assigned to the patient, be within the allowed distance of the patient's
 * location, pass the liveness check, and match their registered face by at least ATTENDANCE_MIN_MATCH percent.
 * An employee with no assigned patient leaves patientId out: attendance is then marked at their zone's location, with the same checks.
 * A failed check answers 422 and is kept as a "Rejected" record for the CRM.
 */
attendanceRouter.post('/', async (req, res) => {
  const body = markSchema.parse(req.body);
  const employeeId = req.auth!.user._id;

  // Where this attendance is marked: a patient, or the employee's zone.
  let place: { patient: Types.ObjectId | null; zone: Types.ObjectId | null; latitude: number; longitude: number; name: string; already: string };
  if (body.patientId) {
    const patient = await Patient.findOne({ _id: body.patientId, assignedEmployees: employeeId }).select('fullName latitude longitude');
    if (!patient) throw new HttpError(404, 'Patient not found');
    if (patient.latitude == null || patient.longitude == null) throw new HttpError(409, "Save the patient's location first");
    place = { patient: patient._id, zone: null, latitude: patient.latitude, longitude: patient.longitude, name: 'the patient', already: 'Attendance is already marked for this patient today' };
  } else {
    if (await Patient.exists({ assignedEmployees: employeeId })) throw new HttpError(409, 'You have patients assigned. Mark attendance at a patient');
    const zone = await zoneOf((await User.findById(employeeId).select('zone'))?.zone ?? '');
    if (!zone) throw new HttpError(409, 'You have no zone yet. Ask an admin to set your zone');
    if (zone.latitude == null || zone.longitude == null) throw new HttpError(409, `The location of ${zone.name} is not set. Ask an admin to add it in Zone Management`);
    place = { patient: null, zone: zone._id, latitude: zone.latitude, longitude: zone.longitude, name: 'your zone', already: 'Attendance is already marked for today' };
  }

  const me = await User.findById(employeeId).select('+faceImage faceRegisteredAt');
  if (!me?.faceImage || !me.faceRegisteredAt) throw new HttpError(409, 'Register your face first');

  const date = dayKey();
  if (await Attendance.exists({ employee: employeeId, patient: place.patient, date, status: 'Present' })) {
    throw new HttpError(409, place.already);
  }

  const addressLookup = reverseGeocode(body.latitude, body.longitude); // runs while the face checks run
  const distance = round(distanceMeters(body.latitude, body.longitude, place.latitude, place.longitude), 1);
  const record = {
    employee: employeeId,
    patient: place.patient,
    zone: place.zone,
    date,
    latitude: body.latitude,
    longitude: body.longitude,
    accuracy: body.accuracy ?? null,
    distanceMeters: distance,
  };
  let selfieBase64 = body.image ?? ''; // the photo kept with the record (for AWS Face Liveness it is the frame AWS picked)
  // `reason` (with any scores) is saved for the admin; `shown` is the plain message the employee sees.
  const reject = async (reason: string, extra: { similarity?: number | null; livenessScore?: number | null; live?: boolean | null } = {}, shown = reason) => {
    await Attendance.create({ ...record, selfie: selfieBase64, address: await addressLookup, status: 'Rejected', reason, ...extra });
    throw new HttpError(422, shown);
  };

  if (distance > env.ATTENDANCE_RADIUS_METERS) {
    await reject(`You are ${Math.round(distance)} m from ${place.name}. Go within ${env.ATTENDANCE_RADIUS_METERS} m and try again`);
  }

  let selfie: Buffer;
  let liveness: { live: boolean; score: number | null };
  let match;
  try {
    if (faceProvider === 'aws') {
      // The app ran the AWS Face Liveness video check: the session must be this employee's, unused, and AWS must say it is a live person.
      if (!body.livenessSessionId) throw new HttpError(400, 'Update the app to mark attendance (a live face check is needed)');
      const claimed = await LivenessSession.findOneAndUpdate({ sessionId: body.livenessSessionId, employee: employeeId, used: false }, { used: true });
      if (!claimed) throw new HttpError(409, 'This face check cannot be used again. Start the check again');
      const result = await getLivenessResult(body.livenessSessionId);
      const score = round(result.confidence / 100, 4);
      if (result.image) selfieBase64 = result.image.toString('base64');
      if (result.status !== 'SUCCEEDED' || !result.image || score < env.ATTENDANCE_MIN_LIVENESS) {
        await reject(`Liveness check failed (${result.status}, confidence ${result.confidence}). Face the camera in good light`, { live: false, livenessScore: score }, 'Liveness check failed. Face the camera in good light and try again');
      }
      selfie = result.image!;
      liveness = { live: true, score };
    } else {
      selfie = bytes(body.image!);
      liveness = await checkLiveness(selfie);
      if (!liveness.live) await reject('Liveness check failed. Face the camera in good light', { live: false, livenessScore: liveness.score });
    }
    match = await compareFaces(bytes(me.faceImage), selfie);
  } catch (e) {
    if (e instanceof NoFaceError) await reject('No face found in the photo. Look straight at the camera', { live: null });
    throw e;
  }
  const live = { live: true, livenessScore: liveness.score, similarity: match.similarity };
  if (match.similarity < env.ATTENDANCE_MIN_MATCH) {
    await reject(`Face did not match (${match.similarity}%). At least ${env.ATTENDANCE_MIN_MATCH}% is needed`, live, 'Face did not match');
  }

  try {
    const saved = await Attendance.create({ ...record, selfie: selfieBase64, address: await addressLookup, status: 'Present', ...live });
    res.status(201).json({ id: saved.id, date, markedAt: saved.createdAt, distanceMeters: distance });
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw new HttpError(409, place.already);
    throw e;
  }
});

// ---- For the CRM ----

const populated = [
  { path: 'employee', select: 'name email' },
  { path: 'patient', select: 'patientId fullName city' },
  { path: 'zone', select: 'name' },
  { path: 'approvedBy', select: 'name' },
] as const;

type Populated = { id: string; approvedBy: { name: string } | null; employee: { id: string; name: string; email: string } | null; patient: { id: string; patientId: string; fullName: string; city: string } | null; zone: { id: string; name: string } | null };

const shape = (doc: { toJSON: () => Record<string, unknown> }) => {
  const json = doc.toJSON() as Record<string, unknown> & Populated;
  const { employee, patient, approvedBy, zone } = json;
  return {
    ...json,
    approvedBy: approvedBy ? { name: approvedBy.name } : null,
    employee: employee ? { id: String(employee.id ?? ''), name: employee.name, email: employee.email } : null,
    patient: patient ? { id: String(patient.id ?? ''), patientId: patient.patientId, fullName: patient.fullName, city: patient.city } : null,
    zone: zone ? { id: String(zone.id ?? ''), name: zone.name } : null,
  };
};

attendanceRouter.get('/', requirePermission('attendance', 'view'), async (req, res) => {
  const { page, limit, search, status, approval, from, to, employee, patient } = listAttendanceQuery.parse(req.query);
  const filter: Record<string, unknown> = {};
  if (status) filter.status = status;
  if (approval) filter.approval = approval;
  if (employee) filter.employee = employee;
  if (patient) filter.patient = patient;
  if (from || to) filter.date = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    const [users, patients, zones] = await Promise.all([User.find({ name: rx }).select('_id'), Patient.find({ $or: [{ fullName: rx }, { patientId: rx }] }).select('_id'), Zone.find({ name: rx }).select('_id')]);
    filter.$or = [{ employee: { $in: users.map((u) => u._id) } }, { patient: { $in: patients.map((p) => p._id) } }, { zone: { $in: zones.map((z) => z._id) } }];
  }
  const [items, total] = await Promise.all([
    Attendance.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate([...populated]),
    Attendance.countDocuments(filter),
  ]);
  res.json(pageResult(items.map(shape), total, page, limit));
});

attendanceRouter.get('/:id', requirePermission('attendance', 'view'), async (req, res) => {
  const doc = await Attendance.findById(idParams.parse(req.params).id).populate([...populated]);
  if (!doc) throw new HttpError(404, 'Attendance record not found');
  res.json(shape(doc));
});

attendanceRouter.get('/:id/photo', requirePermission('attendance', 'view'), async (req, res) => {
  const doc = await Attendance.findById(idParams.parse(req.params).id).select('+selfie');
  if (!doc) throw new HttpError(404, 'Attendance record not found');
  res.json({ image: doc.selfie ? toDataUrl(doc.selfie) : '' });
});

/** A manager confirms a Present record. Only accepted attendance can be approved (a Rejected try is not attendance). */
attendanceRouter.patch('/:id/approve', requirePermission('attendance', 'edit'), async (req, res) => {
  const id = idParams.parse(req.params).id;
  const doc = await Attendance.findById(id);
  if (!doc) throw new HttpError(404, 'Attendance record not found');
  if (doc.status !== 'Present') throw new HttpError(409, 'Only attendance that was accepted can be approved');
  if (doc.approval !== 'Approved') {
    doc.approval = 'Approved';
    doc.approvedAt = new Date();
    doc.approvedBy = req.auth!.user._id;
    await doc.save();
  }
  res.json(shape(await doc.populate([...populated])));
});

/** Removes a record. If it was today's Present record, the employee can mark attendance again. */
attendanceRouter.delete('/:id', requirePermission('attendance', 'delete'), async (req, res) => {
  const gone = await Attendance.findByIdAndDelete(idParams.parse(req.params).id);
  if (!gone) throw new HttpError(404, 'Attendance record not found');
  res.status(204).end();
});

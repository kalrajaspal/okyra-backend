import { Router } from 'express';
import { env } from '../../config/env.js';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/error.js';
import { Attendance } from '../../models/Attendance.js';
import { Patient } from '../../models/Patient.js';
import { User } from '../../models/User.js';
import { reverseGeocode } from '../../services/geocode.js';
import { checkLiveness, compareFaces, NoFaceError } from '../../services/luxand.js';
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
  res.json({ radiusMeters: env.ATTENDANCE_RADIUS_METERS, minMatch: env.ATTENDANCE_MIN_MATCH, minLiveness: env.ATTENDANCE_MIN_LIVENESS });
});

/** The street address of a position, shown on the camera screen before the photo is taken. */
attendanceRouter.get('/address', async (req, res) => {
  const { latitude, longitude } = addressQuery.parse(req.query);
  res.json({ address: await reverseGeocode(latitude, longitude) });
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
 * A failed check answers 422 and is kept as a "Rejected" record for the CRM.
 */
attendanceRouter.post('/', async (req, res) => {
  const body = markSchema.parse(req.body);
  const employeeId = req.auth!.user._id;

  const patient = await Patient.findOne({ _id: body.patientId, assignedEmployees: employeeId }).select('fullName latitude longitude');
  if (!patient) throw new HttpError(404, 'Patient not found');
  if (patient.latitude == null || patient.longitude == null) throw new HttpError(409, "Save the patient's location first");

  const me = await User.findById(employeeId).select('+faceImage faceRegisteredAt');
  if (!me?.faceImage || !me.faceRegisteredAt) throw new HttpError(409, 'Register your face first');

  const date = dayKey();
  if (await Attendance.exists({ employee: employeeId, patient: patient._id, date, status: 'Present' })) {
    throw new HttpError(409, 'Attendance is already marked for this patient today');
  }

  const addressLookup = reverseGeocode(body.latitude, body.longitude); // runs while the face checks run
  const distance = round(distanceMeters(body.latitude, body.longitude, patient.latitude, patient.longitude), 1);
  const record = {
    employee: employeeId,
    patient: patient._id,
    date,
    latitude: body.latitude,
    longitude: body.longitude,
    accuracy: body.accuracy ?? null,
    distanceMeters: distance,
    selfie: body.image,
  };
  const reject = async (reason: string, extra: { similarity?: number | null; livenessScore?: number | null; live?: boolean | null } = {}) => {
    await Attendance.create({ ...record, address: await addressLookup, status: 'Rejected', reason, ...extra });
    throw new HttpError(422, reason);
  };

  if (distance > env.ATTENDANCE_RADIUS_METERS) {
    await reject(`You are ${Math.round(distance)} m from the patient. Go within ${env.ATTENDANCE_RADIUS_METERS} m and try again`);
  }

  const selfie = bytes(body.image);
  let liveness;
  let match;
  try {
    liveness = await checkLiveness(selfie);
    if (!liveness.live) await reject('Liveness check failed. Face the camera in good light', { live: false, livenessScore: liveness.score });
    match = await compareFaces(bytes(me.faceImage), selfie);
  } catch (e) {
    if (e instanceof NoFaceError) await reject('No face found in the photo. Look straight at the camera', { live: null });
    throw e;
  }
  const live = { live: true, livenessScore: liveness?.score ?? null, similarity: match.similarity };
  if (match.similarity < env.ATTENDANCE_MIN_MATCH) {
    await reject(`Face did not match (${match.similarity}%). At least ${env.ATTENDANCE_MIN_MATCH}% is needed`, live);
  }

  try {
    const saved = await Attendance.create({ ...record, address: await addressLookup, status: 'Present', ...live });
    res.status(201).json({ id: saved.id, date, markedAt: saved.createdAt, similarity: match.similarity, distanceMeters: distance });
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw new HttpError(409, 'Attendance is already marked for this patient today');
    throw e;
  }
});

// ---- For the CRM ----

const populated = [
  { path: 'employee', select: 'name email' },
  { path: 'patient', select: 'patientId fullName city' },
  { path: 'approvedBy', select: 'name' },
] as const;

type Populated = { id: string; approvedBy: { name: string } | null; employee: { id: string; name: string; email: string } | null; patient: { id: string; patientId: string; fullName: string; city: string } | null };

const shape = (doc: { toJSON: () => Record<string, unknown> }) => {
  const json = doc.toJSON() as Record<string, unknown> & Populated;
  const { employee, patient, approvedBy } = json;
  return {
    ...json,
    approvedBy: approvedBy ? { name: approvedBy.name } : null,
    employee: employee ? { id: String(employee.id ?? ''), name: employee.name, email: employee.email } : null,
    patient: patient ? { id: String(patient.id ?? ''), patientId: patient.patientId, fullName: patient.fullName, city: patient.city } : null,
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
    const [users, patients] = await Promise.all([User.find({ name: rx }).select('_id'), Patient.find({ $or: [{ fullName: rx }, { patientId: rx }] }).select('_id')]);
    filter.$or = [{ employee: { $in: users.map((u) => u._id) } }, { patient: { $in: patients.map((p) => p._id) } }];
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

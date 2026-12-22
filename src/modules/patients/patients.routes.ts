import { Router } from 'express';
import type { HydratedDocument } from 'mongoose';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/error.js';
import { Attendance } from '../../models/Attendance.js';
import { dayKey } from '../../utils/geo.js';
import { Role } from '../../models/Role.js';
import { User } from '../../models/User.js';
import { Patient, type PatientDoc } from '../../models/Patient.js';
import { nextSequence } from '../../models/Counter.js';
import { idParams } from '../../utils/objectId.js';
import { escapeRegex, pageResult } from '../../utils/pagination.js';
import { locationSchema } from '../auth/auth.schemas.js';
import { ageFromDob, createPatientSchema, listPatientsQuery, updatePatientSchema } from './patients.schemas.js';

export const patientsRouter = Router();
patientsRouter.use(requireAuth);

export const formatPatientId = (n: number) => `PAT-${String(n).padStart(4, '0')}`;

/** Age comes from the date of birth when there is one; otherwise the approximate age is kept and flagged. */
function ageFields(dob: string | undefined, approxAge: number | undefined) {
  if (dob) return { ageYears: ageFromDob(dob), ageApproximate: false };
  return { ageYears: approxAge ?? 0, ageApproximate: true };
}

const keepWhenDifferent = <T extends { sameAsPermanent?: string | undefined; permanentAddress?: string | undefined }>(v: T) =>
  v.sameAsPermanent === 'No' ? v.permanentAddress ?? '' : ''; // the permanent address is only kept when it differs

/** Medical employees can be assigned to a patient: users with an active Medical employee role who are themselves active. */
async function medicalEmployeeFilter() {
  const roles = await Role.find({ roleType: 'Medical employee', status: 'Active' }).select('_id');
  return { role: { $in: roles.map((r) => r._id) }, status: 'Active' as const };
}

async function assertAssignable(ids: string[] | undefined) {
  if (!ids?.length) return;
  const found = await User.countDocuments({ ...(await medicalEmployeeFilter()), _id: { $in: ids } });
  if (found !== ids.length) throw new HttpError(400, 'Only active medical employees can be assigned to a patient');
}

// Declared before /:id so "medical-employees" is not read as an id.
patientsRouter.get('/medical-employees', async (_req, res) => {
  const users = await User.find(await medicalEmployeeFilter()).select('name email').sort({ name: 1 });
  res.json({ items: users.map((u) => ({ id: u.id as string, name: u.name, email: u.email })) });
});

/** The patients assigned to the signed-in employee, in the short form the mobile app shows. No patient permission is needed: being assigned is the access. */
patientsRouter.get('/mine', async (req, res) => {
  const { page, limit, search, status } = listPatientsQuery.parse(req.query);
  const filter: Record<string, unknown> = { assignedEmployees: req.auth!.user._id };
  if (status) filter.status = status;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ fullName: rx }, { patientId: rx }, { mobile: rx }, { city: rx }];
  }
  const [items, total] = await Promise.all([
    Patient.find(filter)
      .select('patientId fullName ageYears ageApproximate gender mobile careLocationType addressLine1 addressLine2 city district state pincode latitude longitude contactName contactMobile status')
      .sort({ fullName: 1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Patient.countDocuments(filter),
  ]);
  // Has this employee already marked attendance at each of these patients today?
  const done = new Set(
    (await Attendance.find({ employee: req.auth!.user._id, patient: { $in: items.map((p) => p._id) }, date: dayKey(), status: 'Present' }).select('patient')).map((a) => String(a.patient)),
  );
  res.json(pageResult(items.map((p) => ({ ...p.toJSON(), attendanceToday: done.has(p.id) })), total, page, limit));
});

/**
 * An assigned employee saves where the patient is, from the mobile app. Allowed once: after that only the web app can change it.
 * Declared before /:id routes; being assigned to the patient is the permission.
 */
patientsRouter.post('/:id/location', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const { latitude, longitude } = locationSchema.parse(req.body);
  const userId = req.auth!.user._id;
  const mine = await Patient.exists({ _id: id, assignedEmployees: userId });
  if (!mine) throw new HttpError(404, 'Patient not found'); // not found and not assigned look the same
  // Atomic: only matches while the patient has no location, so two requests cannot both win.
  const done = await Patient.updateOne({ _id: id, assignedEmployees: userId, latitude: null, longitude: null }, { $set: { latitude, longitude } });
  if (done.modifiedCount === 0) throw new HttpError(409, 'This patient already has a location');
  res.status(201).json({ latitude, longitude });
});

patientsRouter.get('/', requirePermission('patients', 'view'), async (req, res) => {
  const { page, limit, search, status } = listPatientsQuery.parse(req.query);
  const filter: Record<string, unknown> = {};
  if (status) filter.status = status;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ fullName: rx }, { patientId: rx }, { mobile: rx }, { contactName: rx }, { contactMobile: rx }, { city: rx }];
  }
  const [items, total] = await Promise.all([
    Patient.find(filter)
      .sort({ patientId: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Patient.countDocuments(filter),
  ]);
  res.json(pageResult(items.map((p) => p.toJSON()), total, page, limit));
});

patientsRouter.get('/:id', requirePermission('patients', 'view'), async (req, res) => {
  const patient = await Patient.findById(idParams.parse(req.params).id);
  if (!patient) throw new HttpError(404, 'Patient not found');
  res.json(patient.toJSON());
});

patientsRouter.post('/', requirePermission('patients', 'create'), async (req, res) => {
  const { approxAge, ...body } = createPatientSchema.parse(req.body);
  await assertAssignable(body.assignedEmployees);
  const patientId = formatPatientId(await nextSequence('patient'));
  const patient = await Patient.create({
    ...body,
    permanentAddress: keepWhenDifferent(body),
    ...ageFields(body.dob, approxAge),
    patientId,
    createdBy: req.auth!.user._id,
  });
  res.status(201).json(patient.toJSON());
});

patientsRouter.patch('/:id', requirePermission('patients', 'edit'), async (req, res) => {
  const { id } = idParams.parse(req.params);
  const { approxAge, ...changes } = updatePatientSchema.parse(req.body);
  const patient: HydratedDocument<PatientDoc> | null = await Patient.findById(id);
  if (!patient) throw new HttpError(404, 'Patient not found');

  await assertAssignable(changes.assignedEmployees);
  patient.set(changes);
  if (changes.dob !== undefined || approxAge !== undefined) {
    const dob = patient.dob || undefined;
    if (!dob && approxAge === undefined && !patient.ageApproximate) throw new HttpError(400, 'Enter the date of birth or the approximate age');
    patient.set(ageFields(dob, approxAge ?? (patient.ageApproximate ? patient.ageYears : undefined)));
  }
  if (changes.sameAsPermanent !== undefined || changes.permanentAddress !== undefined) {
    patient.permanentAddress = keepWhenDifferent(patient);
  }
  await patient.save();
  res.json(patient.toJSON());
});

patientsRouter.delete('/:id', requirePermission('patients', 'delete'), async (req, res) => {
  const patient = await Patient.findById(idParams.parse(req.params).id);
  if (!patient) throw new HttpError(404, 'Patient not found');
  await patient.deleteOne();
  res.status(204).end();
});

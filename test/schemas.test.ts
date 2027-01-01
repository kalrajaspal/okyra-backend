import { describe, expect, it } from 'vitest';
import { fullAccess, noAccess, normalizePermissions, permissionsSchema } from '../src/config/permissions.js';
import { createUserSchema, updateUserSchema } from '../src/modules/users/users.schemas.js';
import { faceSchema, locationSchema } from '../src/modules/auth/auth.schemas.js';
import { ageFromDob, createPatientSchema, updatePatientSchema } from '../src/modules/patients/patients.schemas.js';
import { formatPatientId } from '../src/modules/patients/patients.routes.js';

const ID = '507f1f77bcf86cd799439011';
const address = { line: '12 Model Town', state: 'Punjab', district: 'Ludhiana', city: 'Ludhiana', pincode: '141001' };
const validUser = { firstName: 'Anita', lastName: 'Rao', email: ' Anita@Example.com ', mobile: '9876543210', password: 'secret123', role: ID, zone: 'North Zone', primaryAddress: address };

describe('permissions', () => {
  it('fills missing modules with no access and removes duplicates', () => {
    const p = permissionsSchema.parse({ users: ['view', 'view', 'create'] });
    expect(p.users).toEqual(['view', 'create']);
    expect(p.patients).toEqual([]);
    expect(Object.keys(p)).toEqual(Object.keys(noAccess()));
  });
  it('rejects unknown modules and actions', () => {
    expect(permissionsSchema.safeParse({ billing: ['view'] }).success).toBe(false);
    expect(permissionsSchema.safeParse({ users: ['explode'] }).success).toBe(false);
  });
  it('normalizes stored data and gives the admin everything', () => {
    expect(normalizePermissions({ users: ['view', 'bogus'] }).users).toEqual(['view']);
    expect(normalizePermissions(undefined).roles).toEqual([]);
    expect(fullAccess().users).toEqual(['view', 'create', 'edit', 'delete']);
  });
});

describe('user schema', () => {
  it('accepts a minimal user and lower-cases the email', () => {
    const u = createUserSchema.parse(validUser);
    expect(u.email).toBe('anita@example.com');
  });
  it.each([
    ['short password', { password: 'short' }],
    ['9-digit mobile', { mobile: '987654321' }],
    ['bad email', { email: 'nope' }],
    ['bad pincode', { primaryAddress: { ...address, pincode: '12345' } }],
    ['missing role', { role: undefined }],
    ['missing zone', { zone: undefined }],
    ['blank zone', { zone: '  ' }],
    ['leaving before joining', { joiningDate: '2025-05-01', leavingDate: '2025-04-01' }],
    ['balance not a 0.5 step', { clBalance: 1.3 }],
    ['negative balance', { compOffBalance: -1 }],
    ['latitude out of range', { baseLatitude: 91, baseLongitude: 77 }],
    ['longitude out of range', { baseLatitude: 28, baseLongitude: 181 }],
    ['latitude without longitude', { baseLatitude: 28.6 }],
    ['longitude without latitude', { baseLongitude: 77.2 }],
  ])('rejects %s', (_label, patch) => {
    expect(createUserSchema.safeParse({ ...validUser, ...patch }).success).toBe(false);
  });
  it('accepts base location coordinates, or none', () => {
    expect(createUserSchema.parse({ ...validUser, baseLatitude: 28.6139, baseLongitude: 77.209 })).toMatchObject({ baseLatitude: 28.6139, baseLongitude: 77.209 });
    expect(createUserSchema.parse({ ...validUser, baseLatitude: null, baseLongitude: null }).baseLatitude).toBeNull();
    expect(updateUserSchema.safeParse({ baseLatitude: -33.86, baseLongitude: 151.2 }).success).toBe(true);
  });
  it('accepts half-day balances, optional fields and a blank reportingTo', () => {
    const u = createUserSchema.parse({ ...validUser, clBalance: 1.5, reportingTo: '', cities: ['Delhi', 'Delhi'], secondaryAddress: null });
    expect(u.clBalance).toBe(1.5);
    expect(u.reportingTo).toBeNull();
    expect(u.cities).toEqual(['Delhi']);
  });
  it('PATCH keeps absent fields absent', () => {
    expect(updateUserSchema.parse({ department: 'Sales' })).toEqual({ department: 'Sales' });
    expect(updateUserSchema.safeParse({ zone: '' }).success).toBe(false); // a zone cannot be cleared
  });
});

describe('patient schema', () => {
  const valid = {
    fullName: 'Ravi Kumar', approxAge: 72, careLocationType: 'Home', addressLine1: '5', addressLine2: 'Model Town', city: 'Ludhiana', state: 'Punjab',
    pincode: '141001', contactName: 'Sunil', contactRelationship: 'Son', contactMobile: '9876543210', updatesAuthorised: 'Yes', consentStatus: 'Pending',
  };
  it('accepts approximate age when there is no date of birth', () => {
    expect(createPatientSchema.safeParse(valid).success).toBe(true);
    const emp = '507f1f77bcf86cd799439011';
    expect(createPatientSchema.parse({ ...valid, assignedEmployees: [emp, emp] }).assignedEmployees).toEqual([emp]);
    expect(createPatientSchema.safeParse({ ...valid, assignedEmployees: ['nope'] }).success).toBe(false);
  });
  it('accepts coordinates, or none', () => {
    expect(createPatientSchema.parse({ ...valid, latitude: 30.9, longitude: 75.85 })).toMatchObject({ latitude: 30.9, longitude: 75.85 });
    expect(createPatientSchema.parse({ ...valid, latitude: null, longitude: null }).latitude).toBeNull();
    expect(updatePatientSchema.safeParse({ latitude: 30.9, longitude: 75.85 }).success).toBe(true);
  });
  it('needs a date of birth or an age', () => {
    const { approxAge: _a, ...noAge } = valid;
    expect(createPatientSchema.safeParse(noAge).success).toBe(false);
    expect(createPatientSchema.safeParse({ ...noAge, dob: '1950-05-10' }).success).toBe(true);
  });
  it.each([
    ['future date of birth', { dob: '2999-01-01' }],
    ['5-digit pin', { pincode: '14100' }],
    ['bad contact mobile', { contactMobile: '12345' }],
    ['age over 120', { approxAge: 130 }],
    ['unknown consent value', { consentStatus: 'Maybe' }],
    ['latitude out of range', { latitude: 95, longitude: 77 }],
    ['longitude without latitude', { longitude: 77.2 }],
    ['empty name', { fullName: '  ' }],
  ])('rejects %s', (_label, patch) => {
    expect(createPatientSchema.safeParse({ ...valid, ...patch }).success).toBe(false);
  });
  it('allows international numbers', () => {
    expect(createPatientSchema.safeParse({ ...valid, contactMobile: '+971501234567' }).success).toBe(true);
  });
  it('PATCH keeps absent fields absent', () => {
    expect(updatePatientSchema.parse({ city: 'Delhi' })).toEqual({ city: 'Delhi' });
  });
  it('computes age and formats ids', () => {
    expect(ageFromDob('1950-05-10', new Date('2026-12-20'))).toBe(76);
    expect(ageFromDob('1950-12-31', new Date('2026-12-20'))).toBe(75);
    expect(formatPatientId(1)).toBe('PAT-0001');
    expect(formatPatientId(12345)).toBe('PAT-12345');
  });
});

describe('face and location (mobile first-time setup)', () => {
  const jpeg = `/9j/${'A'.repeat(40)}`;
  it('accepts a JPEG or PNG photo, with or without the data: prefix', () => {
    expect(faceSchema.parse({ image: jpeg }).image).toBe(jpeg);
    expect(faceSchema.parse({ image: `data:image/jpeg;base64,${jpeg}` }).image).toBe(jpeg);
    expect(faceSchema.safeParse({ image: `iVBOR${'A'.repeat(20)}` }).success).toBe(true);
  });
  it('rejects empty, non-image, non-base64 and oversized photos', () => {
    expect(faceSchema.safeParse({ image: `/9j/${'A'.repeat(1_000_000)}` }).success).toBe(true); // a big phone photo is fine
    for (const image of ['', 'hello world', 'R0lGODlh' + 'A'.repeat(20), '/9j/not base64!', `/9j/${'A'.repeat(6_000_001)}`]) {
      expect(faceSchema.safeParse({ image }).success).toBe(false);
    }
  });
  it('checks the latitude and longitude range', () => {
    expect(locationSchema.safeParse({ latitude: 30.9, longitude: 75.85 }).success).toBe(true);
    for (const bad of [{ latitude: 91, longitude: 0 }, { latitude: 0, longitude: -181 }, { latitude: 1 }, { latitude: '1', longitude: '2' }]) {
      expect(locationSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('attendance schemas', () => {
  const img = `/9j/${'A'.repeat(200)}`;
  it('needs a patient, a photo and a valid position', async () => {
    const { markSchema } = await import('../src/modules/attendance/attendance.schemas.js');
    const ok = { patientId: '507f1f77bcf86cd799439011', image: img, latitude: 30.9, longitude: 75.85 };
    expect(markSchema.safeParse(ok).success).toBe(true);
    expect(markSchema.safeParse({ ...ok, latitude: 120 }).success).toBe(false);
    expect(markSchema.safeParse({ ...ok, patientId: 'x' }).success).toBe(false);
    expect(markSchema.safeParse({ ...ok, image: '' }).success).toBe(false);
    const { image: _photo, ...noPhoto } = ok;
    expect(markSchema.safeParse(noPhoto).success).toBe(false); // needs a photo or a liveness session
    expect(markSchema.safeParse({ ...noPhoto, livenessSessionId: 'abc-123' }).success).toBe(true);
  });
  it('measures distance in metres', async () => {
    const { distanceMeters } = await import('../src/utils/geo.js');
    expect(distanceMeters(30.9, 75.85, 30.9, 75.85)).toBe(0);
    expect(Math.round(distanceMeters(30.9, 75.85, 31.0, 75.85))).toBeGreaterThan(11000);
    expect(distanceMeters(30.9, 75.85, 30.9, 75.8505)).toBeLessThan(60);
  });
});

describe('attendance address and filters', () => {
  it('checks the position and the approval filter', async () => {
    const { addressQuery, listAttendanceQuery } = await import('../src/modules/attendance/attendance.schemas.js');
    expect(addressQuery.safeParse({ latitude: '30.9', longitude: '75.85' }).success).toBe(true);
    expect(addressQuery.safeParse({ latitude: '300', longitude: '75' }).success).toBe(false);
    expect(listAttendanceQuery.parse({ approval: 'Approved' }).approval).toBe('Approved');
    expect(listAttendanceQuery.safeParse({ approval: 'Maybe' }).success).toBe(false);
  });
});

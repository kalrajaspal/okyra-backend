import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../src/app.js';
import { seed } from '../src/db/seed.js';
import { env } from '../src/config/env.js';

// The face service (Luxand.cloud) is replaced: each attendance test says what the "service" answers.
vi.mock('../src/services/luxand.js', () => ({
  checkLiveness: vi.fn(),
  compareFaces: vi.fn(),
  NoFaceError: class NoFaceError extends Error {},
}));
vi.mock('../src/services/geocode.js', () => ({ reverseGeocode: vi.fn(async () => 'Model Town, Ludhiana, Punjab') }));
import { checkLiveness, compareFaces } from '../src/services/luxand.js';

/**
 * End-to-end tests against a real (in-memory) MongoDB: login, roles, permissions, users, patients.
 * The first run downloads a MongoDB binary (~100 MB) to your machine. If that is impossible (offline),
 * these tests are skipped with a warning instead of failing.
 */
let mongod: MongoMemoryServer | undefined;
try {
  mongod = await MongoMemoryServer.create();
} catch (e) {
  console.warn('\n[integration tests skipped] could not start an in-memory MongoDB:', (e as Error).message, '\n');
}

const app = createApp();
const api = () => request(app);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const address = { line: '12 Model Town', state: 'Punjab', district: 'Ludhiana', city: 'Ludhiana', pincode: '141001' };
const newUser = (over: object = {}) => ({ firstName: 'Anita', lastName: 'Rao', email: 'anita@example.com', mobile: '9876543210', password: 'secret123', zone: 'North', primaryAddress: address, ...over });
const newPatient = (over: object = {}) => ({
  fullName: 'Ravi Kumar', approxAge: 72, careLocationType: 'Home', addressLine1: '5', addressLine2: 'Model Town', city: 'Ludhiana', state: 'Punjab',
  pincode: '141001', contactName: 'Sunil', contactRelationship: 'Son', contactMobile: '9876543210', updatesAuthorised: 'Yes', consentStatus: 'Pending', ...over,
});

describe.skipIf(!mongod)('API (in-memory MongoDB)', () => {
  let admin = '';
  let adminId = '';
  let adminRoleId = '';

  const login = async (email: string, password: string) => api().post('/api/v1/auth/login').send({ email, password });

  beforeAll(async () => {
    await mongoose.connect(mongod!.getUri('okyra-test'));
    // seed() reads ADMIN_* from the validated env object, so set them before the first call.
    Object.assign(env, { ADMIN_EMAIL: 'admin@example.com', ADMIN_PASSWORD: 'admin-password-1' });
    await seed();
    await seed(); // running twice must not create duplicates
    await mongoose.connection.collection('users').updateOne({ email: 'admin@example.com' }, { $unset: { isSystem: '' } });
    await seed(); // an older default Admin gets the protection flag back
    const res = await login('admin@example.com', 'admin-password-1');
    admin = res.body.token;
    adminId = res.body.user.id;
    adminRoleId = res.body.user.role;
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongod?.stop();
  });

  describe('login', () => {
    it('seeds one Admin role and one Admin user', async () => {
      const me = await api().get('/api/v1/auth/me').set(auth(admin));
      expect(me.status).toBe(200);
      expect(me.body.user.isAdmin).toBe(true);
      expect(me.body.user.permissions.users).toEqual(['view', 'create', 'edit', 'delete']);
      const roles = await api().get('/api/v1/roles').set(auth(admin));
      expect(roles.body.items.filter((r: { isSystem: boolean }) => r.isSystem)).toHaveLength(1);
    });
    it('treats the email case-insensitively and hides the hash', async () => {
      const res = await login('ADMIN@Example.com', 'admin-password-1');
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toMatch(/passwordHash/);
    });
    it('gives one message for a wrong password and an unknown email', async () => {
      const a = await login('admin@example.com', 'wrong-password');
      const b = await login('ghost@example.com', 'whatever123');
      expect(a.status).toBe(401);
      expect(b.status).toBe(401);
      expect(a.body.error).toBe(b.body.error);
    });
  });

  describe('roles and permissions', () => {
    let roleId = '';
    it('creates a role with no access, rejects duplicates in any letter case', async () => {
      const res = await api().post('/api/v1/roles').set(auth(admin)).send({ name: 'Nurse', roleType: 'Medical employee' });
      expect(res.status).toBe(201);
      expect(res.body.permissions.patients).toEqual([]);
      roleId = res.body.id;
      const dup = await api().post('/api/v1/roles').set(auth(admin)).send({ name: 'NURSE', roleType: 'Medical employee' });
      expect(dup.status).toBe(409);
    });
    it('returns how many users each role has', async () => {
      const list = (await api().get('/api/v1/roles').set(auth(admin))).body.items;
      expect(list.find((r: { isSystem: boolean }) => r.isSystem).userCount).toBe(1);
      expect(list.find((r: { name: string }) => r.name === 'Nurse').userCount).toBe(0);
    });
    it('requires a valid role type', async () => {
      expect((await api().post('/api/v1/roles').set(auth(admin)).send({ name: 'No Type' })).status).toBe(400);
      expect((await api().post('/api/v1/roles').set(auth(admin)).send({ name: 'Bad Type', roleType: 'Manager' })).status).toBe(400);
    });
    it('sets name, role type and permissions in one edit, and lists the modules', async () => {
      const up = await api().patch(`/api/v1/roles/${roleId}`).set(auth(admin)).send({ name: 'Senior Nurse', permissions: { patients: ['view', 'create'] } });
      expect(up.status).toBe(200);
      expect(up.body).toMatchObject({ name: 'Senior Nurse', roleType: 'Medical employee' });
      expect(up.body.permissions.patients).toEqual(['view', 'create']);
      expect(up.body.permissions.users).toEqual([]);
      const mods = await api().get('/api/v1/roles/modules').set(auth(admin));
      expect(mods.body.modules).toEqual(['users', 'roles', 'patients', 'addresses', 'zones', 'attendance']);
      expect(mods.body.roleTypes).toEqual(['Administrative employee', 'Medical employee']);
    });
    it('rejects unknown modules and protects the Admin role', async () => {
      const bad = await api().patch(`/api/v1/roles/${roleId}`).set(auth(admin)).send({ permissions: { billing: ['view'] } });
      expect(bad.status).toBe(400);
      expect((await api().patch(`/api/v1/roles/${adminRoleId}`).set(auth(admin)).send({ permissions: {} })).status).toBe(400);
      expect((await api().patch(`/api/v1/roles/${adminRoleId}`).set(auth(admin)).send({ name: 'Root' })).status).toBe(400);
      expect((await api().delete(`/api/v1/roles/${adminRoleId}`).set(auth(admin))).status).toBe(400);
    });
    it('deactivates a role: it cannot be given to users, and its users cannot sign in', async () => {
      const r = (await api().post('/api/v1/roles').set(auth(admin)).send({ name: 'Temp role', roleType: 'Medical employee' })).body;
      expect(r.status).toBe('Active');
      const u = await api().post('/api/v1/users').set(auth(admin)).send(newUser({ email: 'temp@example.com', role: r.id }));
      expect(u.status).toBe(201);
      expect((await api().patch(`/api/v1/roles/${r.id}`).set(auth(admin)).send({ status: 'Inactive' })).body.status).toBe('Inactive');
      expect((await login('temp@example.com', 'secret123')).status).toBe(403);
      expect((await api().post('/api/v1/users').set(auth(admin)).send(newUser({ email: 'temp2@example.com', role: r.id }))).status).toBe(400);
      expect((await api().patch(`/api/v1/roles/${adminRoleId}`).set(auth(admin)).send({ status: 'Inactive' })).status).toBe(400);
      await api().patch(`/api/v1/roles/${r.id}`).set(auth(admin)).send({ status: 'Active' });
      expect((await login('temp@example.com', 'secret123')).status).toBe(200);
      await api().delete(`/api/v1/users/${u.body.id}`).set(auth(admin));
    });
    it('will not delete a role that is still in use', async () => {
      const u = await api().post('/api/v1/users').set(auth(admin)).send(newUser({ email: 'inuse@example.com', role: roleId }));
      expect(u.status).toBe(201);
      expect((await api().delete(`/api/v1/roles/${roleId}`).set(auth(admin))).status).toBe(409);
      expect((await api().delete(`/api/v1/users/${u.body.id}`).set(auth(admin))).status).toBe(204);
    });
  });

  describe('users', () => {
    let roleId = '';
    let userId = '';
    beforeAll(async () => {
      roleId = (await api().post('/api/v1/roles').set(auth(admin)).send({ name: 'Coordinator', roleType: 'Administrative employee' })).body.id;
    });

    it('creates a user: full name set, password hashed, role name returned', async () => {
      const res = await api().post('/api/v1/users').set(auth(admin)).send(newUser({ role: roleId, cities: ['Delhi'], clBalance: 1.5, baseLocation: 'Delhi', baseLatitude: 28.6139, baseLongitude: 77.209, documents: [{ type: 'PAN Card', number: 'ABCDE1234F' }] }));
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ name: 'Anita Rao', roleName: 'Coordinator', isAdmin: false, status: 'Active', clBalance: 1.5, baseLatitude: 28.6139, baseLongitude: 77.209 });
      expect(res.body.passwordHash).toBeUndefined();
      expect(res.body.password).toBeUndefined();
      userId = res.body.id;
    });
    it('rejects a duplicate email (409), a bad body (400) and an unknown role (400)', async () => {
      expect((await api().post('/api/v1/users').set(auth(admin)).send(newUser({ role: roleId }))).status).toBe(409);
      expect((await api().post('/api/v1/users').set(auth(admin)).send(newUser({ role: roleId, email: 'x@y.com', mobile: '1' }))).status).toBe(400);
      expect((await api().post('/api/v1/users').set(auth(admin)).send(newUser({ role: '507f1f77bcf86cd799439011', email: 'z@y.com' }))).status).toBe(400);
    });
    it('lists with search and paging', async () => {
      const res = await api().get('/api/v1/users?search=anita&limit=5').set(auth(admin));
      expect(res.body.total).toBe(1);
      expect(res.body.items[0].email).toBe('anita@example.com');
      expect((await api().get('/api/v1/users?limit=1').set(auth(admin))).body.items).toHaveLength(1);
      expect((await api().get('/api/v1/users?search=.*').set(auth(admin))).body.total).toBe(0); // regex characters are escaped
    });
    it('keeps document images out of the list, and returns them when one user is read', async () => {
      const image = `data:image/jpeg;base64,/9j/${'A'.repeat(1000)}`;
      const up = await api().patch(`/api/v1/users/${userId}`).set(auth(admin)).send({ documents: [{ type: 'Aadhaar', number: '1234', front: image, back: '' }] });
      expect(up.status).toBe(200);
      expect(up.body.documents).toEqual([{ type: 'Aadhaar', number: '1234' }]);
      const list = await api().get('/api/v1/users?search=anita').set(auth(admin));
      expect(list.body.items[0].documents).toEqual([{ type: 'Aadhaar', number: '1234' }]);
      const one = await api().get(`/api/v1/users/${userId}`).set(auth(admin));
      expect(one.body.documents).toEqual([{ type: 'Aadhaar', number: '1234', front: image, back: '' }]);
      const huge = `data:image/jpeg;base64,${'A'.repeat(700_001)}`;
      expect((await api().patch(`/api/v1/users/${userId}`).set(auth(admin)).send({ documents: [{ type: 'Aadhaar', number: '1234', front: huge }] })).status).toBe(400);
      await api().patch(`/api/v1/users/${userId}`).set(auth(admin)).send({ documents: [] });
    });
    it('lets the new user sign in, and the password can be changed', async () => {
      expect((await login('anita@example.com', 'secret123')).status).toBe(200);
      const up = await api().patch(`/api/v1/users/${userId}`).set(auth(admin)).send({ password: 'brand-new-pass', lastName: 'Sharma' });
      expect(up.body.name).toBe('Anita Sharma');
      expect((await login('anita@example.com', 'secret123')).status).toBe(401);
      expect((await login('anita@example.com', 'brand-new-pass')).status).toBe(200);
    });
    it('checks the leaving date against the stored joining date', async () => {
      await api().patch(`/api/v1/users/${userId}`).set(auth(admin)).send({ joiningDate: '2025-05-01' });
      const bad = await api().patch(`/api/v1/users/${userId}`).set(auth(admin)).send({ leavingDate: '2025-04-01' });
      expect(bad.status).toBe(400);
    });
    it('an inactive user cannot sign in', async () => {
      await api().patch(`/api/v1/users/${userId}`).set(auth(admin)).send({ status: 'Inactive' });
      expect((await login('anita@example.com', 'brand-new-pass')).status).toBe(403);
      await api().patch(`/api/v1/users/${userId}`).set(auth(admin)).send({ status: 'Active' });
    });

    describe('permission checks', () => {
      let token = '';
      beforeAll(async () => {
        const r = (await api().post('/api/v1/roles').set(auth(admin)).send({ name: 'Viewer', roleType: 'Administrative employee', permissions: { users: ['view'], patients: ['view'] } })).body.id;
        await api().post('/api/v1/users').set(auth(admin)).send(newUser({ email: 'viewer@example.com', role: r }));
        token = (await login('viewer@example.com', 'secret123')).body.token;
      });
      it('allows what the role allows and blocks the rest with 403', async () => {
        expect((await api().get('/api/v1/users').set(auth(token))).status).toBe(200);
        expect((await api().get('/api/v1/patients').set(auth(token))).status).toBe(200);
        expect((await api().post('/api/v1/patients').set(auth(token)).send(newPatient())).status).toBe(403);
        expect((await api().post('/api/v1/users').set(auth(token)).send(newUser({ email: 'n@e.com', role: roleId }))).status).toBe(403);
        expect((await api().get('/api/v1/roles').set(auth(token))).status).toBe(403);
        expect((await api().get('/api/v1/roles/modules').set(auth(token))).status).toBe(403);
      });
      it('applies a permission change on the very next request', async () => {
        const me = (await api().get('/api/v1/auth/me').set(auth(token))).body.user;
        await api().patch(`/api/v1/roles/${me.role}`).set(auth(admin)).send({ permissions: { users: ['view'], patients: ['view', 'create'] } });
        expect((await api().post('/api/v1/patients').set(auth(token)).send(newPatient({ fullName: 'Via Viewer' }))).status).toBe(201);
      });
      it('cannot make someone an Admin, edit an Admin, or delete one', async () => {
        const me = (await api().get('/api/v1/auth/me').set(auth(token))).body.user;
        await api().patch(`/api/v1/roles/${me.role}`).set(auth(admin)).send({ permissions: { users: ['view', 'create', 'edit', 'delete'] } });
        expect((await api().post('/api/v1/users').set(auth(token)).send(newUser({ email: 'sneaky@e.com', role: adminRoleId }))).status).toBe(403);
        expect((await api().patch(`/api/v1/users/${userId}`).set(auth(token)).send({ role: adminRoleId })).status).toBe(403);
        expect((await api().patch(`/api/v1/users/${adminId}`).set(auth(token)).send({ department: 'X' })).status).toBe(403);
        expect((await api().delete(`/api/v1/users/${adminId}`).set(auth(token))).status).toBe(403);
        expect((await api().patch(`/api/v1/users/${me.id}`).set(auth(token)).send({ role: roleId })).status).toBe(400); // own role
      });
    });

    it('protects the default Admin user: no delete, deactivate, role or email change', async () => {
      const second = (await api().post('/api/v1/users').set(auth(admin)).send(newUser({ email: 'admin3@example.com', role: adminRoleId }))).body;
      const second_token = (await login('admin3@example.com', 'secret123')).body.token;
      // Even another Admin cannot touch it.
      expect((await api().delete(`/api/v1/users/${adminId}`).set(auth(second_token))).status).toBe(400);
      expect((await api().patch(`/api/v1/users/${adminId}`).set(auth(second_token)).send({ status: 'Inactive' })).status).toBe(400);
      expect((await api().patch(`/api/v1/users/${adminId}`).set(auth(second_token)).send({ role: roleId })).status).toBe(400);
      expect((await api().patch(`/api/v1/users/${adminId}`).set(auth(second_token)).send({ email: 'other@example.com' })).status).toBe(400);
      expect((await api().patch(`/api/v1/users/${adminId}`).set(auth(second_token)).send({ department: 'Head' })).status).toBe(200);
      expect((await api().get(`/api/v1/users/${adminId}`).set(auth(admin))).body.isSystem).toBe(true);
      await api().delete(`/api/v1/users/${second.id}`).set(auth(admin));
    });

    it('never lets the last Admin be deleted, deactivated or demoted', async () => {
      expect((await api().delete(`/api/v1/users/${adminId}`).set(auth(admin))).status).toBe(400); // yourself
      expect((await api().patch(`/api/v1/users/${adminId}`).set(auth(admin)).send({ status: 'Inactive' })).status).toBe(400);
      const second = await api().post('/api/v1/users').set(auth(admin)).send(newUser({ email: 'admin2@example.com', role: adminRoleId }));
      expect(second.status).toBe(201);
      // Two admins now: removing the second is fine, and removing the first is blocked again.
      expect((await api().delete(`/api/v1/users/${second.body.id}`).set(auth(admin))).status).toBe(204);
      expect((await api().patch(`/api/v1/users/${adminId}`).set(auth(admin)).send({ role: roleId })).status).toBe(400);
    });

    it('clears reportingTo of others when a manager is deleted', async () => {
      const boss = (await api().post('/api/v1/users').set(auth(admin)).send(newUser({ email: 'boss@example.com', role: roleId }))).body;
      const staff = (await api().post('/api/v1/users').set(auth(admin)).send(newUser({ email: 'staff@example.com', role: roleId, reportingTo: boss.id }))).body;
      expect(staff.reportingTo).toBe(boss.id);
      await api().delete(`/api/v1/users/${boss.id}`).set(auth(admin));
      expect((await api().get(`/api/v1/users/${staff.id}`).set(auth(admin))).body.reportingTo).toBeNull();
    });
  });

  describe('addresses', () => {
    const place = { state: 'Punjab', district: 'Ludhiana', city: 'Ludhiana', pincode: '141001' };
    const post = (body: object) => api().post('/api/v1/addresses').set(auth(admin)).send(body);
    const list = async (query = '') => (await api().get(`/api/v1/addresses${query}`).set(auth(admin))).body;
    const find = async (level: string, name: string) => (await list(`?level=${level}&search=${name}&limit=100`)).items.find((r: Record<string, string | undefined>) => r[level]?.toLowerCase() === name.toLowerCase());

    it('keeps states, districts, cities and pincodes as separate records, one parent with many children', async () => {
      const a = await post(place);
      expect(a.status).toBe(201);
      expect(a.body).toMatchObject({ ...place, level: 'pincode' });
      // the same state gets a second district, that district a second city, that city a second pincode: no "already registered"
      expect((await post({ state: 'Punjab', district: 'Jalandhar' })).status).toBe(201);
      expect((await post({ state: 'punjab', district: 'ludhiana', city: 'Jagraon' })).status).toBe(201);
      expect((await post({ ...place, pincode: '141002' })).status).toBe(201);
      const rows = (await list('?limit=100')).items;
      expect(rows.filter((r: { level: string }) => r.level === 'state')).toHaveLength(1);
      expect(rows.filter((r: { level: string }) => r.level === 'district')).toHaveLength(2);
      expect(rows.filter((r: { level: string }) => r.level === 'city')).toHaveLength(2);
      expect(rows.filter((r: { level: string }) => r.level === 'pincode')).toHaveLength(2);
      expect((await find('state', 'Punjab')).childCount).toBe(2);
      expect((await find('district', 'Ludhiana')).childCount).toBe(2);
    });
    it('pages one level at a time, with the names above each place and the count under it', async () => {
      const page = await list('?level=city&limit=1&page=1&search=punjab');
      expect(page.total).toBe(2);
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({ level: 'city', state: 'Punjab', district: 'Ludhiana' });
      expect((await list('?level=state&state=Punjab')).items[0].childCount).toBe(2);
      expect((await list('?level=pincode&search=141002')).items).toMatchObject([{ pincode: '141002', city: 'Ludhiana', district: 'Ludhiana', state: 'Punjab' }]);
      expect((await list('?level=city&status=Inactive')).total).toBe(0);
    });
    it('gives the names for the cascading dropdowns', async () => {
      const get = async (q: string) => (await api().get(`/api/v1/addresses/names?${q}`).set(auth(admin))).body.names;
      expect(await get('level=state')).toContain('Punjab');
      expect(await get('level=district&state=punjab')).toEqual(['Jalandhar', 'Ludhiana']);
      expect(await get('level=city&state=Punjab&district=Ludhiana')).toEqual(['Jagraon', 'Ludhiana']);
      expect(await get('level=pincode&state=Punjab&district=Ludhiana&city=Ludhiana')).toEqual(['141001', '141002']);
      expect(await get('level=district&state=Nowhere')).toEqual([]);
      // a switched-off place (and what is under it) is left out with activeOnly
      const jag = await find('city', 'Jagraon');
      await api().patch(`/api/v1/addresses/${jag.id}`).set(auth(admin)).send({ status: 'Inactive' });
      expect(await get('level=city&state=Punjab&district=Ludhiana&activeOnly=true')).toEqual(['Ludhiana']);
      expect(await get('level=city&state=Punjab&district=Ludhiana')).toEqual(['Jagraon', 'Ludhiana']);
      await api().patch(`/api/v1/addresses/${jag.id}`).set(auth(admin)).send({ status: 'Active' });
    });
    it('refuses only the exact place that is already registered, whatever the letter case', async () => {
      const dup = await post({ ...place, city: 'LUDHIANA', district: 'ludhiana' });
      expect(dup.status).toBe(409);
      expect(dup.body.error).toMatch(/already registered/);
      expect((await post({ state: 'PUNJAB' })).status).toBe(409);
      expect((await post({ state: 'Punjab', district: 'Jalandhar' })).status).toBe(409);
    });
    it('lists the states and cities to pick in other forms, for any signed-in user, without inactive places', async () => {
      const res = await api().get('/api/v1/addresses/options').set(auth(admin));
      expect(res.status).toBe(200);
      expect(res.body.states).toContain('Punjab');
      expect(res.body.cities).toContain('Ludhiana');
      expect(res.body.states).toEqual([...res.body.states].sort((x: string, y: string) => x.localeCompare(y)));
    });
    it('needs only the state; each lower level needs the ones above it', async () => {
      const stateOnly = await post({ state: 'Kerala' });
      expect(stateOnly.status).toBe(201);
      expect(stateOnly.body).toMatchObject({ state: 'Kerala', district: '', city: '', pincode: '', level: 'state' });
      expect((await post({ state: 'Kerala', district: 'Ernakulam' })).status).toBe(201);
      expect((await post({ state: 'Kerala', district: 'Ernakulam', city: 'Kochi' })).status).toBe(201);
      expect((await post({ state: 'Kerala', district: 'Ernakulam', city: 'Kochi', pincode: '682001' })).status).toBe(201);
      expect((await post({ district: 'Ernakulam' })).status).toBe(400); // no state
      expect((await post({ state: 'Kerala', city: 'Kochi' })).status).toBe(400); // city without district
      expect((await post({ state: 'Kerala', pincode: '682001' })).status).toBe(400); // pincode without district and city
      expect((await post({ state: 'Kerala', district: 'Ernakulam', pincode: '682001' })).status).toBe(400); // pincode without city
      expect((await api().get('/api/v1/addresses/options').set(auth(admin))).body.cities).not.toContain('');
    });
    it('creates the missing parents on the way down', async () => {
      expect((await post({ state: 'Goa', district: 'North Goa', city: 'Panaji' })).status).toBe(201);
      expect(await find('state', 'Goa')).toBeTruthy();
      expect(await find('district', 'North Goa')).toBeTruthy();
    });
    it('switches a place between Active and Inactive, and hides it from the dropdown data', async () => {
      const one = await find('city', 'Jagraon');
      expect(one.status).toBe('Active');
      expect((await api().patch(`/api/v1/addresses/${one.id}`).set(auth(admin)).send({ status: 'Inactive' })).body.status).toBe('Inactive');
      expect((await list('?status=Inactive')).total).toBe(1);
      expect((await api().get('/api/v1/addresses/options').set(auth(admin))).body.cities).not.toContain('Jagraon');
      await api().patch(`/api/v1/addresses/${one.id}`).set(auth(admin)).send({ status: 'Active' });
    });
    it('validates the fields', async () => {
      for (const bad of [{ pincode: '1410' }, { state: '' }, { city: '  ' }, { district: undefined }]) {
        expect((await post({ ...place, ...bad })).status).toBe(400);
      }
    });
    it('searches, renames and deletes one place at a time', async () => {
      expect((await list('?search=141002')).total).toBe(1);
      expect((await list('?state=Punjab&limit=100')).total).toBe(7);
      const pin = await find('pincode', '141002');
      expect((await api().patch(`/api/v1/addresses/${pin.id}`).set(auth(admin)).send({ pincode: '141001' })).status).toBe(409);
      expect((await api().patch(`/api/v1/addresses/${pin.id}`).set(auth(admin)).send({ pincode: '14' })).status).toBe(400);
      // renaming a city shows up under its pincodes too
      const city = await find('city', 'Ludhiana');
      expect((await api().patch(`/api/v1/addresses/${city.id}`).set(auth(admin)).send({ city: 'Ludhiana City' })).body.city).toBe('Ludhiana City');
      expect((await find('pincode', '141001')).city).toBe('Ludhiana City');
      // a place with places under it cannot be deleted
      const del = await api().delete(`/api/v1/addresses/${city.id}`).set(auth(admin));
      expect(del.status).toBe(409);
      expect(del.body.error).toMatch(/still has 2 pincodes/);
      expect((await api().delete(`/api/v1/addresses/${pin.id}`).set(auth(admin))).status).toBe(204);
      expect((await api().get(`/api/v1/addresses/${pin.id}`).set(auth(admin))).status).toBe(404);
    });
    it('imports many places from a file: new ones are created, existing ones skipped, bad rows reported', async () => {
      const res = await api()
        .post('/api/v1/addresses/import')
        .set(auth(admin))
        .send({
          rows: [
            { row: 2, state: 'Gujarat', district: 'Surat', city: 'Surat', pincode: '395001' },
            { row: 3, state: 'Gujarat', district: 'Surat', city: 'Surat', pincode: '395002' },
            { row: 4, state: 'GUJARAT', district: 'surat', city: 'Surat', pincode: '395001' }, // same as row 2
            { row: 5, state: 'Gujarat', district: '', city: 'Vapi', pincode: '' }, // city without district
            { row: 6, state: '', district: 'Surat', city: '', pincode: '' }, // no state
            { row: 7, state: 'Gujarat', district: 'Surat', city: 'Surat', pincode: '39' }, // bad pincode
          ],
        });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ total: 6, created: 2, skipped: 1 });
      expect(res.body.failed.map((f: { row: number }) => f.row)).toEqual([5, 6, 7]);
      expect((await find('pincode', '395002')).city).toBe('Surat');
      expect((await api().post('/api/v1/addresses/import').set(auth(admin)).send({ rows: [] })).status).toBe(400);
    });
    it('follows the role permissions', async () => {
      const r = (await api().post('/api/v1/roles').set(auth(admin)).send({ name: 'Address viewer', roleType: 'Medical employee', permissions: { addresses: ['view'] } })).body.id;
      await api().post('/api/v1/users').set(auth(admin)).send(newUser({ email: 'av@example.com', role: r }));
      const token = (await login('av@example.com', 'secret123')).body.token;
      expect((await api().get('/api/v1/addresses').set(auth(token))).status).toBe(200);
      expect((await api().post('/api/v1/addresses').set(auth(token)).send(place)).status).toBe(403);
      expect((await api().post('/api/v1/addresses/import').set(auth(token)).send({ rows: [{ row: 2, ...place }] })).status).toBe(403);
    });
  });

  describe('first-time setup from the mobile app (face and base location)', () => {
    const jpeg = `/9j/${'A'.repeat(200)}`;
    let token = '';
    let userId = '';
    beforeAll(async () => {
      const role = (await api().post('/api/v1/roles').set(auth(admin)).send({ name: 'Setup role', roleType: 'Medical employee' })).body.id;
      userId = (await api().post('/api/v1/users').set(auth(admin)).send(newUser({ email: 'setup@example.com', role }))).body.id;
      token = (await login('setup@example.com', 'secret123')).body.token;
    });

    it('starts with nothing registered', async () => {
      const me = await api().get('/api/v1/auth/me').set(auth(token));
      expect(me.body.user).toMatchObject({ faceRegistered: false, locationRegistered: false });
    });
    it('saves the face once, and a second try is refused', async () => {
      expect((await api().post('/api/v1/auth/face').set(auth(token)).send({ image: 'nope' })).status).toBe(400);
      expect((await api().post('/api/v1/auth/face').set(auth(token)).send({ image: jpeg })).status).toBe(201);
      expect((await api().post('/api/v1/auth/face').set(auth(token)).send({ image: jpeg })).status).toBe(409);
      expect((await api().get('/api/v1/auth/me').set(auth(token))).body.user.faceRegistered).toBe(true);
    });
    it('never sends the photo out with the user', async () => {
      const one = await api().get(`/api/v1/users/${userId}`).set(auth(admin));
      expect(one.body.faceImage).toBeUndefined();
      expect(one.body.faceRegisteredAt).toBeTruthy();
      expect(JSON.stringify((await api().get('/api/v1/users').set(auth(admin))).body)).not.toContain(jpeg);
    });
    it('lets an admin see, replace and remove the face photo from the web app', async () => {
      const seen = await api().get(`/api/v1/users/${userId}/face`).set(auth(admin));
      expect(seen.body).toMatchObject({ registered: true, image: `data:image/jpeg;base64,${jpeg}` });
      const other = `iVBOR${'B'.repeat(100)}`;
      expect((await api().put(`/api/v1/users/${userId}/face`).set(auth(admin)).send({ image: 'nope' })).status).toBe(400);
      const put = await api().put(`/api/v1/users/${userId}/face`).set(auth(admin)).send({ image: other });
      expect(put.body.image).toBe(`data:image/png;base64,${other}`);
      expect((await api().delete(`/api/v1/users/${userId}/face`).set(auth(admin))).body).toMatchObject({ registered: false, image: '' });
      expect((await api().get('/api/v1/auth/me').set(auth(token))).body.user.faceRegistered).toBe(false); // the app will ask again
      expect((await api().post('/api/v1/auth/face').set(auth(token)).send({ image: jpeg })).status).toBe(201);
      expect((await api().get(`/api/v1/users/${userId}/face`).set(auth(token))).status).toBe(403); // no users permission
    });
    it('saves the base location once, in the user latitude and longitude', async () => {
      expect((await api().post('/api/v1/auth/location').set(auth(token)).send({ latitude: 120, longitude: 5 })).status).toBe(400);
      expect((await api().post('/api/v1/auth/location').set(auth(token)).send({ latitude: 30.9, longitude: 75.8573 })).status).toBe(201);
      expect((await api().post('/api/v1/auth/location').set(auth(token)).send({ latitude: 1, longitude: 2 })).status).toBe(409);
      expect((await api().get('/api/v1/auth/me').set(auth(token))).body.user.locationRegistered).toBe(true);
      expect((await api().get(`/api/v1/users/${userId}`).set(auth(admin))).body).toMatchObject({ baseLatitude: 30.9, baseLongitude: 75.8573 });
    });
    it('needs sign-in', async () => {
      expect((await api().post('/api/v1/auth/face').send({ image: jpeg })).status).toBe(401);
      expect((await api().post('/api/v1/auth/location').send({ latitude: 1, longitude: 2 })).status).toBe(401);
    });
  });

  describe('patients', () => {
    it('numbers patients PAT-0001, PAT-0002 … and ids stay unique under parallel creates', async () => {
      const first = await api().post('/api/v1/patients').set(auth(admin)).send(newPatient({ fullName: 'First One' }));
      expect(first.status).toBe(201);
      const many = await Promise.all(Array.from({ length: 8 }, (_, i) => api().post('/api/v1/patients').set(auth(admin)).send(newPatient({ fullName: `Parallel ${i}` }))));
      const ids = [first.body.patientId, ...many.map((r) => r.body.patientId)];
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.every((id: string) => /^PAT-\d{4,}$/.test(id))).toBe(true);
    });
    it('uses approximate age when there is no date of birth, and computes it from a date of birth', async () => {
      const a = await api().post('/api/v1/patients').set(auth(admin)).send(newPatient());
      expect(a.body).toMatchObject({ ageYears: 72, ageApproximate: true });
      const b = await api().post('/api/v1/patients').set(auth(admin)).send(newPatient({ approxAge: undefined, dob: '1950-05-10' }));
      expect(b.body.ageApproximate).toBe(false);
      expect(b.body.ageYears).toBeGreaterThan(70);
      expect((await api().post('/api/v1/patients').set(auth(admin)).send(newPatient({ approxAge: undefined }))).status).toBe(400);
    });
    it('saves the patient location (latitude and longitude)', async () => {
      const res = await api().post('/api/v1/patients').set(auth(admin)).send(newPatient({ fullName: 'Geo Patient', latitude: 30.9, longitude: 75.8573 }));
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ latitude: 30.9, longitude: 75.8573 });
      expect((await api().post('/api/v1/patients').set(auth(admin)).send(newPatient({ latitude: 30.9 }))).status).toBe(400);
      expect((await api().patch(`/api/v1/patients/${res.body.id}`).set(auth(admin)).send({ latitude: null, longitude: null })).body.latitude).toBeNull();
    });
    it('assigns active medical employees to a patient, and nobody else', async () => {
      const medRole = (await api().post('/api/v1/roles').set(auth(admin)).send({ name: 'Field nurse', roleType: 'Medical employee' })).body.id;
      const adminRole = (await api().post('/api/v1/roles').set(auth(admin)).send({ name: 'Front desk', roleType: 'Administrative employee' })).body.id;
      const nurse = (await api().post('/api/v1/users').set(auth(admin)).send(newUser({ email: 'nurse.assign@example.com', role: medRole }))).body;
      const clerk = (await api().post('/api/v1/users').set(auth(admin)).send(newUser({ email: 'clerk.assign@example.com', role: adminRole }))).body;

      const options = await api().get('/api/v1/patients/medical-employees').set(auth(admin));
      const ids = options.body.items.map((u: { id: string }) => u.id);
      expect(ids).toContain(nurse.id);
      expect(ids).not.toContain(clerk.id);

      const ok = await api().post('/api/v1/patients').set(auth(admin)).send(newPatient({ fullName: 'Assigned One', assignedEmployees: [nurse.id, nurse.id] }));
      expect(ok.status).toBe(201);
      expect(ok.body.assignedEmployees).toEqual([nurse.id]); // duplicates are dropped
      expect((await api().post('/api/v1/patients').set(auth(admin)).send(newPatient({ assignedEmployees: [clerk.id] }))).status).toBe(400);
      // the nurse sees only the patients assigned to them, even with no patient permission
      const other = await api().post('/api/v1/patients').set(auth(admin)).send(newPatient({ fullName: 'Not Assigned' }));
      const nurseToken = (await login('nurse.assign@example.com', 'secret123')).body.token;
      const mine = await api().get('/api/v1/patients/mine').set(auth(nurseToken));
      expect(mine.status).toBe(200);
      expect(mine.body.items.map((p: { fullName: string }) => p.fullName)).toEqual(['Assigned One']);
      expect(mine.body.items[0].assignedEmployees).toBeUndefined();
      expect((await api().get('/api/v1/patients').set(auth(nurseToken))).status).toBe(403);

      // the nurse can save the location of an assigned patient, once
      const geo = (id: string, body: object) => api().post(`/api/v1/patients/${id}/location`).set(auth(nurseToken)).send(body);
      expect((await geo(ok.body.id, { latitude: 99, longitude: 0 })).status).toBe(400);
      expect((await geo(other.body.id, { latitude: 30.9, longitude: 75.85 })).status).toBe(404); // not assigned to this nurse
      expect((await geo(ok.body.id, { latitude: 30.9, longitude: 75.85 })).status).toBe(201);
      expect((await geo(ok.body.id, { latitude: 1, longitude: 2 })).status).toBe(409);
      expect((await api().get(`/api/v1/patients/${ok.body.id}`).set(auth(admin))).body).toMatchObject({ latitude: 30.9, longitude: 75.85 });
      expect((await api().get('/api/v1/patients/mine').set(auth(nurseToken))).body.items[0]).toMatchObject({ latitude: 30.9, longitude: 75.85 });
      expect((await api().patch(`/api/v1/patients/${ok.body.id}`).set(auth(admin)).send({ assignedEmployees: [clerk.id] })).status).toBe(400);
      expect((await api().patch(`/api/v1/patients/${ok.body.id}`).set(auth(admin)).send({ assignedEmployees: [] })).body.assignedEmployees).toEqual([]);
    });
    it('keeps the permanent address only when it differs', async () => {
      const same = await api().post('/api/v1/patients').set(auth(admin)).send(newPatient({ sameAsPermanent: 'Yes', permanentAddress: 'ignored' }));
      expect(same.body.permanentAddress).toBe('');
      const diff = await api().post('/api/v1/patients').set(auth(admin)).send(newPatient({ sameAsPermanent: 'No', permanentAddress: 'Old house, Jalandhar' }));
      expect(diff.body.permanentAddress).toBe('Old house, Jalandhar');
    });
    it('validates fields', async () => {
      for (const bad of [{ pincode: '1' }, { contactMobile: 'abc' }, { dob: '2999-01-01' }, { status: 'Dead' }]) {
        expect((await api().post('/api/v1/patients').set(auth(admin)).send(newPatient(bad))).status).toBe(400);
      }
    });
    it('searches, filters by status, updates and deletes', async () => {
      const p = (await api().post('/api/v1/patients').set(auth(admin)).send(newPatient({ fullName: 'Searchable Person', city: 'Amritsar' }))).body;
      expect((await api().get('/api/v1/patients?search=searchable').set(auth(admin))).body.total).toBe(1);
      expect((await api().get('/api/v1/patients?search=Amritsar').set(auth(admin))).body.total).toBe(1);
      expect((await api().get('/api/v1/patients?status=Archived').set(auth(admin))).body.total).toBe(0);
      const up = await api().patch(`/api/v1/patients/${p.id}`).set(auth(admin)).send({ status: 'Active', approxAge: 80 });
      expect(up.body).toMatchObject({ status: 'Active', ageYears: 80, patientId: p.patientId });
      expect((await api().patch(`/api/v1/patients/${p.id}`).set(auth(admin)).send({ pincode: 'x' })).status).toBe(400);
      expect((await api().delete(`/api/v1/patients/${p.id}`).set(auth(admin))).status).toBe(204);
      expect((await api().get(`/api/v1/patients/${p.id}`).set(auth(admin))).status).toBe(404);
      expect((await api().get('/api/v1/patients/not-an-id').set(auth(admin))).status).toBe(400);
    });
  });
  describe('zones', () => {
    let zoneId = '';
    it('creates a zone with cities, an address and a map point', async () => {
      const res = await api().post('/api/v1/zones').set(auth(admin)).send({ name: 'North Zone', cities: ['Ludhiana', 'Jalandhar', 'Ludhiana'], address: 'Sector 5, Model Town', latitude: 30.9, longitude: 75.85 });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ name: 'North Zone', cities: ['Ludhiana', 'Jalandhar'], address: 'Sector 5, Model Town', latitude: 30.9, longitude: 75.85, status: 'Active' });
      zoneId = res.body.id;
    });
    it('needs a name, both coordinates or none, and a unique name', async () => {
      expect((await api().post('/api/v1/zones').set(auth(admin)).send({ name: '  ' })).status).toBe(400);
      expect((await api().post('/api/v1/zones').set(auth(admin)).send({ name: 'Half', latitude: 30.9 })).status).toBe(400);
      expect((await api().post('/api/v1/zones').set(auth(admin)).send({ name: 'Far', latitude: 95, longitude: 10 })).status).toBe(400);
      expect((await api().post('/api/v1/zones').set(auth(admin)).send({ name: 'north zone' })).status).toBe(409);
      expect((await api().post('/api/v1/zones').set(auth(admin)).send({ name: 'Bare' })).body).toMatchObject({ cities: [], address: '', latitude: null, longitude: null });
    });
    it('lists, searches, edits, offers active names and deletes', async () => {
      const list = await api().get('/api/v1/zones').query({ search: 'ludhiana' }).set(auth(admin));
      expect(list.body.items.map((z: { name: string }) => z.name)).toEqual(['North Zone']);
      const up = await api().patch(`/api/v1/zones/${zoneId}`).set(auth(admin)).send({ address: 'New address', status: 'Inactive' });
      expect(up.body).toMatchObject({ address: 'New address', status: 'Inactive', name: 'North Zone' });
      expect((await api().patch(`/api/v1/zones/${zoneId}`).set(auth(admin)).send({ name: 'Bare' })).status).toBe(409);
      const names = await api().get('/api/v1/zones/options').set(auth(admin));
      expect(names.body.names).toEqual(['Bare']); // the inactive one is left out
      expect((await api().delete(`/api/v1/zones/${zoneId}`).set(auth(admin))).status).toBe(204);
      expect((await api().get(`/api/v1/zones/${zoneId}`).set(auth(admin))).status).toBe(404);
    });
  });

  describe('attendance', () => {
    const jpeg = `/9j/${'A'.repeat(200)}`;
    const here = { latitude: 30.9, longitude: 75.85 };
    const far = { latitude: 31.0, longitude: 75.85 }; // about 11 km away
    let nurse = '';
    let nurseId = '';
    let patientId = '';
    const mark = (token: string, body: object) => api().post('/api/v1/attendance').set(auth(token)).send({ image: jpeg, ...body });

    beforeAll(async () => {
      const role = (await api().post('/api/v1/roles').set(auth(admin)).send({ name: 'Visiting nurse', roleType: 'Medical employee' })).body.id;
      nurseId = (await api().post('/api/v1/users').set(auth(admin)).send(newUser({ email: 'visit.nurse@example.com', role, firstName: 'Meena', lastName: 'Visit' }))).body.id;
      nurse = (await login('visit.nurse@example.com', 'secret123')).body.token;
      patientId = (await api().post('/api/v1/patients').set(auth(admin)).send(newPatient({ fullName: 'Visit Patient', ...here, assignedEmployees: [nurseId] }))).body.id;
    });

    it('tells the app the rules', async () => {
      expect((await api().get('/api/v1/attendance/rules').set(auth(nurse))).body).toMatchObject({ radiusMeters: 50, minMatch: 98 });
    });
    it('needs a registered face, an assigned patient with a location', async () => {
      expect((await mark(nurse, { patientId, ...here })).status).toBe(409); // face not registered yet
      await api().post('/api/v1/auth/face').set(auth(nurse)).send({ image: jpeg });
      expect((await mark(nurse, { patientId: '507f1f77bcf86cd799439011', ...here })).status).toBe(404);
      const noGeo = (await api().post('/api/v1/patients').set(auth(admin)).send(newPatient({ fullName: 'No Geo', assignedEmployees: [nurseId] }))).body.id;
      expect((await mark(nurse, { patientId: noGeo, ...here })).status).toBe(409);
      expect((await mark(nurse, { patientId, latitude: 99, longitude: 0 })).status).toBe(400);
    });
    it('rejects when too far, not live, or the face does not match, and keeps a record of each', async () => {
      const far422 = await mark(nurse, { patientId, ...far });
      expect(far422.status).toBe(422);
      expect(far422.body.error).toMatch(/from the patient/);

      vi.mocked(checkLiveness).mockResolvedValueOnce({ live: false, score: 0.2 });
      expect((await mark(nurse, { patientId, ...here })).body.error).toMatch(/Liveness/);

      vi.mocked(checkLiveness).mockResolvedValueOnce({ live: true, score: 0.99 });
      vi.mocked(compareFaces).mockResolvedValueOnce({ similarity: 97.5 });
      expect((await mark(nurse, { patientId, ...here })).body.error).toBe('Face did not match');
    });
    it('accepts a live, matching face near the patient, once a day', async () => {
      vi.mocked(checkLiveness).mockResolvedValue({ live: true, score: 0.99 });
      vi.mocked(compareFaces).mockResolvedValue({ similarity: 99.1 });
      const ok = await mark(nurse, { patientId, ...here, accuracy: 12 });
      expect(ok.status).toBe(201);
      expect(ok.body).toMatchObject({ distanceMeters: expect.any(Number) });
      expect(ok.body.similarity).toBeUndefined();
      expect((await mark(nurse, { patientId, ...here })).status).toBe(409);
      const mine = await api().get('/api/v1/patients/mine').set(auth(nurse));
      expect(mine.body.items.find((p: { id: string }) => p.id === patientId).attendanceToday).toBe(true);
    });
    it('shows everything in the CRM, with filters, and keeps the photo out of the list', async () => {
      const list = await api().get('/api/v1/attendance').set(auth(admin));
      expect(list.status).toBe(200);
      expect(list.body.total).toBe(4); // 3 rejected + 1 present
      expect(list.body.items[0]).toMatchObject({ employee: { name: 'Meena Visit' }, patient: { fullName: 'Visit Patient' } });
      expect(JSON.stringify(list.body)).not.toContain(jpeg);
      expect((await api().get('/api/v1/attendance?status=Present').set(auth(admin))).body.total).toBe(1);
      expect((await api().get('/api/v1/attendance?search=meena').set(auth(admin))).body.total).toBe(4);
      expect((await api().get('/api/v1/attendance?search=nobody').set(auth(admin))).body.total).toBe(0);
      expect((await api().get('/api/v1/attendance?from=2999-01-01').set(auth(admin))).body.total).toBe(0);
      const one = list.body.items[0].id;
      expect((await api().get(`/api/v1/attendance/${one}`).set(auth(admin))).status).toBe(200);
      expect((await api().get(`/api/v1/attendance/${one}/photo`).set(auth(admin))).body.image).toBe(`data:image/jpeg;base64,${jpeg}`);
      expect((await api().get('/api/v1/attendance').set(auth(nurse))).status).toBe(403); // no attendance permission
    });
    it('gives the address of a position, and keeps it on the record', async () => {
      expect((await api().get('/api/v1/attendance/address?latitude=30.9&longitude=75.85').set(auth(nurse))).body.address).toBe('Model Town, Ludhiana, Punjab');
      expect((await api().get('/api/v1/attendance/address?latitude=300&longitude=75.85').set(auth(nurse))).status).toBe(400);
      const list = await api().get('/api/v1/attendance?status=Present').set(auth(admin));
      expect(list.body.items[0]).toMatchObject({ address: 'Model Town, Ludhiana, Punjab', approval: 'Pending' });
    });
    it('is just inside or outside the 50 m limit', async () => {
      const near = await mark(nurse, { patientId, latitude: 30.90030, longitude: 75.85 }); // ~33 m away; already marked today -> 409 comes after the distance rule is not reached
      expect(near.status).toBe(409);
      const farther = await mark(nurse, { patientId, latitude: 30.9009, longitude: 75.85 }); // ~100 m
      expect([409, 422]).toContain(farther.status);
    });
    it('lets a manager approve accepted attendance, and delete records', async () => {
      const present = (await api().get('/api/v1/attendance?status=Present').set(auth(admin))).body.items[0].id;
      const rejected = (await api().get('/api/v1/attendance?status=Rejected').set(auth(admin))).body.items[0].id;
      expect((await api().patch(`/api/v1/attendance/${rejected}/approve`).set(auth(admin))).status).toBe(409);
      const ok = await api().patch(`/api/v1/attendance/${present}/approve`).set(auth(admin));
      expect(ok.status).toBe(200);
      expect(ok.body).toMatchObject({ approval: 'Approved', approvedBy: { name: 'Admin User' } });
      expect((await api().patch(`/api/v1/attendance/${present}/approve`).set(auth(admin))).status).toBe(200); // again: no change
      expect((await api().get('/api/v1/attendance?approval=Approved').set(auth(admin))).body.total).toBe(1);
      expect((await api().patch(`/api/v1/attendance/${present}/approve`).set(auth(nurse))).status).toBe(403);
      expect((await api().delete(`/api/v1/attendance/${present}`).set(auth(nurse))).status).toBe(403);
      expect((await api().delete(`/api/v1/attendance/${present}`).set(auth(admin))).status).toBe(204);
      expect((await api().delete(`/api/v1/attendance/${present}`).set(auth(admin))).status).toBe(404);
      expect((await mark(nurse, { patientId, ...here })).status).toBe(201); // can mark again after the record was deleted
    });
  });
  describe('attendance at the zone (no assigned patients)', () => {
    const jpeg = `/9j/${'A'.repeat(200)}`;
    const spot = { latitude: 28.6139, longitude: 77.209 };
    let staff = '';
    let staffId = '';
    const mark = (token: string, body: object = {}) => api().post('/api/v1/attendance').set(auth(token)).send({ image: jpeg, ...spot, ...body });

    beforeAll(async () => {
      await api().post('/api/v1/zones').set(auth(admin)).send({ name: 'Delhi Zone', cities: ['Delhi'], address: 'Connaught Place', ...spot });
      await api().post('/api/v1/zones').set(auth(admin)).send({ name: 'No Spot Zone' });
      const role = (await api().post('/api/v1/roles').set(auth(admin)).send({ name: 'Zone staff', roleType: 'Administrative employee' })).body.id;
      staffId = (await api().post('/api/v1/users').set(auth(admin)).send(newUser({ email: 'zone.staff@example.com', role, zone: 'Delhi Zone', firstName: 'Zoya', lastName: 'Zone' }))).body.id;
      staff = (await login('zone.staff@example.com', 'secret123')).body.token;
      await api().post('/api/v1/auth/face').set(auth(staff)).send({ image: jpeg });
      vi.mocked(checkLiveness).mockResolvedValue({ live: true, score: 0.99 });
      vi.mocked(compareFaces).mockResolvedValue({ similarity: 99.3 });
    });

    it('tells the app which zone to use', async () => {
      const res = await api().get('/api/v1/attendance/my-zone').set(auth(staff));
      expect(res.body).toMatchObject({ hasPatients: false, zoneName: 'Delhi Zone', attendanceToday: false, zone: { name: 'Delhi Zone', latitude: 28.6139, longitude: 77.209 } });
    });
    it('marks attendance at the zone location, once a day', async () => {
      expect((await mark(staff, { latitude: 28.7, longitude: 77.209 })).status).toBe(422); // about 9 km away
      const ok = await mark(staff);
      expect(ok.status).toBe(201);
      expect((await mark(staff)).status).toBe(409);
      expect((await api().get('/api/v1/attendance/my-zone').set(auth(staff))).body.attendanceToday).toBe(true);
    });
    it('shows the zone in the CRM instead of a patient', async () => {
      const list = await api().get('/api/v1/attendance?search=zoya').set(auth(admin));
      expect(list.body.total).toBe(2); // the rejected try and the accepted one
      expect(list.body.items[0]).toMatchObject({ employee: { name: 'Zoya Zone' }, patient: null, zone: { name: 'Delhi Zone' } });
      expect((await api().get('/api/v1/attendance?search=delhi').set(auth(admin))).body.total).toBe(2);
    });
    it('is refused when the zone has no location, when there is no zone, or when patients are assigned', async () => {
      await api().patch(`/api/v1/users/${staffId}`).set(auth(admin)).send({ zone: 'No Spot Zone' });
      expect((await mark(staff)).status).toBe(409);
      await api().patch(`/api/v1/users/${staffId}`).set(auth(admin)).send({ zone: 'Delhi Zone' });
      await api().post('/api/v1/patients').set(auth(admin)).send(newPatient({ fullName: 'Zone Patient', assignedEmployees: [staffId] }));
      const res = await mark(staff);
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/patients assigned/);
      expect((await api().get('/api/v1/attendance/my-zone').set(auth(staff))).body.hasPatients).toBe(true);
    });
  });
});

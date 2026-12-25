import { describe, expect, it } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';

// These run without a database: every protected route must refuse a missing / bad token before touching it.
const app = createApp();
const routes: [string, string][] = [
  ['get', '/api/v1/auth/me'], ['get', '/api/v1/users'], ['post', '/api/v1/users'], ['get', '/api/v1/roles'], ['post', '/api/v1/roles'],
  ['get', '/api/v1/roles/modules'], ['patch', '/api/v1/roles/507f1f77bcf86cd799439011'], ['get', '/api/v1/patients'], ['get', '/api/v1/patients/mine'], ['post', '/api/v1/auth/face'], ['get', '/api/v1/attendance'], ['get', '/api/v1/attendance/507f1f77bcf86cd799439011'], ['get', '/api/v1/attendance/507f1f77bcf86cd799439011/photo'], ['post', '/api/v1/attendance'], ['get', '/api/v1/attendance/rules'], ['post', '/api/v1/attendance/liveness'], ['get', '/api/v1/attendance/address'], ['patch', '/api/v1/attendance/507f1f77bcf86cd799439011/approve'], ['delete', '/api/v1/attendance/507f1f77bcf86cd799439011'], ['get', '/api/v1/users/507f1f77bcf86cd799439011/face'], ['put', '/api/v1/users/507f1f77bcf86cd799439011/face'], ['delete', '/api/v1/users/507f1f77bcf86cd799439011/face'], ['post', '/api/v1/patients/507f1f77bcf86cd799439011/location'], ['post', '/api/v1/auth/location'], ['get', '/api/v1/patients/medical-employees'], ['post', '/api/v1/patients'],
  ['delete', '/api/v1/patients/507f1f77bcf86cd799439011'], ['get', '/api/v1/addresses'], ['post', '/api/v1/addresses'], ['post', '/api/v1/addresses/import'], ['get', '/api/v1/addresses/options'], ['get', '/api/v1/addresses/names?level=state'],
];

describe('auth guard', () => {
  it.each(routes)('%s %s needs a token', async (method, path) => {
    const res = await (request(app) as unknown as Record<string, (p: string) => request.Test>)[method]!(path);
    expect(res.status).toBe(401);
  });
  it('rejects a garbage token', async () => {
    const res = await request(app).get('/api/v1/users').set('Authorization', 'Bearer not-a-token');
    expect(res.status).toBe(401);
  });
  it('rejects a token signed with another secret', async () => {
    const token = jwt.sign({ sub: '507f1f77bcf86cd799439011' }, 'x'.repeat(40));
    const res = await request(app).get('/api/v1/users').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });
  it('rejects an expired token', async () => {
    const token = jwt.sign({ sub: '507f1f77bcf86cd799439011' }, process.env.JWT_SECRET!, { expiresIn: -10 });
    const res = await request(app).get('/api/v1/users').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });
  it('validates the login body before touching the database', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({ email: 'nope' });
    expect(res.status).toBe(400);
  });
  it('answers malformed JSON with 400, not 500', async () => {
    const res = await request(app).post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{bad');
    expect(res.status).toBe(400);
  });
});

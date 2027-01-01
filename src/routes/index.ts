import { Router } from 'express';
import { addressesRouter } from '../modules/addresses/addresses.routes.js';
import { attendanceRouter } from '../modules/attendance/attendance.routes.js';
import { authRouter } from '../modules/auth/auth.routes.js';
import { patientsRouter } from '../modules/patients/patients.routes.js';
import { rolesRouter } from '../modules/roles/roles.routes.js';
import { usersRouter } from '../modules/users/users.routes.js';
import { zonesRouter } from '../modules/zones/zones.routes.js';

export const apiRouter = Router();
apiRouter.use('/auth', authRouter);
apiRouter.use('/users', usersRouter);
apiRouter.use('/roles', rolesRouter);
apiRouter.use('/patients', patientsRouter);
apiRouter.use('/addresses', addressesRouter);
apiRouter.use('/zones', zonesRouter);
apiRouter.use('/attendance', attendanceRouter);

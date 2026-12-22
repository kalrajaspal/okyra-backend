# okyra-backend

Express + TypeScript + MongoDB (Mongoose). Auth, Users, Roles (with their permissions), Patients and Addresses.

## Run

```sh
npm install
cp .env.example .env     # then fill in MONGO_URI, JWT_SECRET, ADMIN_PASSWORD
npm run dev
```

On start the server connects to MongoDB, makes sure the locked **Admin** role exists, and (when `ADMIN_EMAIL` + `ADMIN_PASSWORD` are set) creates the first Admin user.

Scripts: `npm run dev | build | start | typecheck | lint | test`.
`npm test` also runs end-to-end tests on an in-memory MongoDB (the first run downloads a MongoDB binary; they are skipped if that fails).

## API (`/api/v1`, JSON)

Everything except `POST /auth/login` needs `Authorization: Bearer <token>`.
Errors look like `{ "error": "message" }`; validation errors are `400 { error, issues[] }`.
Lists return `{ items, total, page, limit, pages }` and accept `?page=&limit=&search=`.

| Area | Endpoints | Permission |
| --- | --- | --- |
| Auth | `POST /auth/login {email,password}` → `{token,user}` · `GET /auth/me` | – |
| Users | `GET /users` (`?role=&status=`) · `GET /users/:id` · `POST /users` · `PATCH /users/:id` · `DELETE /users/:id` | `users`: view / create / edit / delete |
| Roles + permissions | `GET /roles` · `GET /roles/modules` · `GET /roles/:id` · `POST /roles {name,roleType,permissions}` · `PATCH /roles/:id {name?,roleType?,permissions?}` · `DELETE /roles/:id` | `roles`: view / create / edit / delete |
| Addresses (four collections: a state has many districts, a district many cities, a city many pincodes) | `GET /addresses` (`?state=&level=&status=&search=`: one row per state / district / city / pincode) · `GET /addresses/:id` (`level:id`) · `POST /addresses {state,district?,city?,pincode?}` (missing parents are created, 409 only if the deepest place exists) · `PATCH /addresses/:id` (rename that place / status) · `DELETE /addresses/:id` (refused while it has children) · `POST /addresses/import {rows:[{row,state,district,city,pincode}]}` (max 5000; created / skipped / failed per row) · `GET /addresses/names?level=` · `GET /addresses/export` · `GET /addresses/options` | `states`, `districts`, `cities`, `pincodes` |
| Patients | `GET /patients` (`?status=`) · `GET /patients/:id` · `POST /patients` · `PATCH /patients/:id` · `DELETE /patients/:id` | `patients` |

Rules worth knowing
- The **Admin** role is locked: full access, cannot be edited or deleted. Only an Admin can create, edit, delete or promote an Admin, and the last active Admin can never be removed, deactivated or demoted.
- Users cannot change their own role, deactivate or delete themselves.
- A role in use cannot be deleted. Role names are unique, whatever the letter case.
- `roleType` is `Administrative employee` or `Medical employee` (required). Role changes apply on the very next request (permissions are read from the database, not from the token).
- A state + district + city + pincode can be registered only once (letter case ignored).
- Role lists include `userCount`.
- Patient IDs are `PAT-0001`, `PAT-0002`, … from an atomic counter. A patient needs a date of birth or an approximate age.
- Passwords are stored as bcrypt hashes and never returned.
- File fields (profile image, document front/back) hold file names only; there is no upload endpoint yet.

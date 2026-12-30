const mongoose = require('mongoose');
const User = require('../models/User');
const { listAuthSessions } = require('../services/authSessionService');
const { decodeCursor } = require('../services/activityFeed');
const { VIEWS, getUsersActivity, listUserActivity } = require('../services/userActivity');
const { success } = require('../utils/response');
const { PROFILE_FIELDS, getUserProfile } = require('../utils/userProfile');

const ALLOWED_FIELDS = new Set(['nombre', 'correo', 'telefono', 'color', 'rol', 'status']);
const ALLOWED_ROLES = new Set(['developer', 'admin', 'user', 'consultor', 'organizador']);
const ALLOWED_STATUSES = new Set(['activo', 'inactivo', 'suspendido']);

const validateUserInput = (body, partial) => {
  const errors = {};
  const value = {};

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { errors: { body: 'A JSON object is required' }, value };
  }
  for (const field of Object.keys(body)) {
    if (!ALLOWED_FIELDS.has(field)) errors[field] = 'Unknown field';
  }

  if (!partial || body.nombre !== undefined) {
    if (typeof body.nombre !== 'string' || !body.nombre.trim()) {
      errors.nombre = 'A name is required';
    } else if (body.nombre.trim().length > 120) {
      errors.nombre = 'Must not exceed 120 characters';
    } else {
      value.nombre = body.nombre.trim();
    }
  }

  if (!partial || body.correo !== undefined) {
    if (typeof body.correo !== 'string' || !body.correo.trim()) {
      errors.correo = 'An email is required';
    } else {
      const correo = body.correo.trim().toLowerCase();
      if (correo.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) {
        errors.correo = 'Must be a valid email address';
      } else {
        value.correo = correo;
      }
    }
  }

  if (body.telefono !== undefined) {
    if (body.telefono === null || (typeof body.telefono === 'string' && !body.telefono.trim())) {
      if (partial) value.telefono = undefined;
    } else if (typeof body.telefono !== 'string') {
      errors.telefono = 'Must be a valid phone number';
    } else {
      const telefono = body.telefono.trim();
      const digits = telefono.replace(/\D/g, '');
      if (!/^\+?[\d\s().-]+$/.test(telefono) || digits.length < 7 || digits.length > 15) {
        errors.telefono = 'Must be a valid phone number';
      } else {
        value.telefono = telefono;
      }
    }
  }

  if (body.rol !== undefined) {
    if (!ALLOWED_ROLES.has(body.rol)) errors.rol = `Must be one of: ${[...ALLOWED_ROLES].join(', ')}`;
    else value.rol = body.rol;
  }
  if (body.status !== undefined) {
    if (!ALLOWED_STATUSES.has(body.status)) errors.status = `Must be one of: ${[...ALLOWED_STATUSES].join(', ')}`;
    else value.status = body.status;
  }
  if (body.color !== undefined) {
    if (typeof body.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(body.color)) {
      errors.color = 'Must be a valid six-digit hex color';
    } else {
      value.color = body.color.toLowerCase();
    }
  }

  return { errors, value };
};

const publicUser = (user) => ({
  _id: user._id,
  nombre: user.nombre,
  correo: user.correo,
  telefono: user.telefono,
  color: getUserProfile(user).color,
  perfil: getUserProfile(user),
  rol: user.rol,
  status: user.status,
  autenticacion: {
    proveedor: user.autenticacion?.proveedor,
    ultimoAcceso: user.autenticacion?.ultimoAcceso,
  },
  createdAt: user.createdAt,
  updatedAt: user.updatedAt,
});

const sendValidationFailure = (res, errors) =>
  res.status(400).json({ success: false, message: 'Validation failed', errors });

const validateId = (id, res) => {
  if (mongoose.isValidObjectId(id)) return true;
  res.status(400).json({ success: false, message: 'Invalid user ID' });
  return false;
};

const sendDatabaseError = (err, res, next) => {
  if (err.name === 'ValidationError') {
    const errors = Object.fromEntries(
      Object.entries(err.errors).map(([field, detail]) => [field, detail.message])
    );
    return sendValidationFailure(res, errors);
  }
  if (err.code === 11000) {
    const duplicateField = Object.keys(err.keyPattern || err.keyValue || {})[0];
    const message = duplicateField === 'telefono'
      ? 'A user with this phone number already exists'
      : 'A user with this email already exists';
    return res.status(409).json({ success: false, message });
  }
  return next(err);
};

/** Solo un developer puede nombrar developers o modificar sus cuentas. */
const rejectDeveloperChange = (req, res, ...roles) => {
  if (!roles.includes('developer') || req.user?.rol === 'developer') return false;
  res.status(403).json({
    success: false,
    message: 'Solo un developer puede asignar ese rol o modificar la cuenta de un developer.',
  });
  return true;
};

const isLastActiveDeveloper = async (user, nextRole, nextStatus) => {
  if (user.rol !== 'developer' || user.status !== 'activo') return false;
  if (nextRole === 'developer' && nextStatus === 'activo') return false;
  return (await User.countDocuments({ rol: 'developer', status: 'activo' })) <= 1;
};

const getUsers = async (req, res, next) => {
  try {
    const users = await User.find()
      .select(`nombre correo telefono ${PROFILE_FIELDS} rol status autenticacion.proveedor autenticacion.ultimoAcceso createdAt updatedAt`)
      .sort({ nombre: 1 });
    const activity = await getUsersActivity(users);
    return success(
      res,
      users.map((user) => ({ ...publicUser(user), actividad: activity.get(String(user._id)) })),
      'Users fetched',
    );
  } catch (err) {
    return next(err);
  }
};

/** Lo que hizo una persona (`view=movements`) o cuándo se conectó (`view=connections`, con sus sesiones abiertas). */
const getUserActivity = async (req, res, next) => {
  if (!validateId(req.params.id, res)) return undefined;
  const { view = 'movements' } = req.query;
  const limit = req.query.limit === undefined ? 20 : Number(req.query.limit);
  const cursor = decodeCursor(req.query.cursor);
  if (!Object.hasOwn(VIEWS, view) || !Number.isInteger(limit) || limit < 1 || limit > 100 || !cursor) {
    return res.status(400).json({ success: false, message: 'Invalid view, limit or cursor' });
  }

  try {
    const user = await User.findById(req.params.id).select('correo').lean();
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });
    const [activity, sessions] = await Promise.all([
      listUserActivity(user._id, { view, limit, cursor }),
      view === 'connections' ? listAuthSessions(user) : [],
    ]);
    return success(res, {
      ...activity,
      sessions: sessions.map((session) => ({
        id: String(session._id),
        device: session.device || '',
        startedAt: session.createdAt,
        lastActivityAt: session.lastActivityAt,
      })),
    }, 'User activity fetched');
  } catch (err) {
    return next(err);
  }
};

const createUser = async (req, res, next) => {
  const { errors, value } = validateUserInput(req.body, false);
  if (Object.keys(errors).length) return sendValidationFailure(res, errors);
  if (rejectDeveloperChange(req, res, value.rol)) return undefined;

  try {
    const { color, ...account } = value;
    const user = await User.create({
      ...account,
      ...(color ? { perfil: { color } } : {}),
      rol: value.rol || 'user',
      status: value.status || 'activo',
    });
    req.auditSubject = user.nombre;
    return success(res, publicUser(user), 'User created', 201);
  } catch (err) {
    return sendDatabaseError(err, res, next);
  }
};

const updateUser = async (req, res, next) => {
  if (!validateId(req.params.id, res)) return undefined;
  const { errors, value } = validateUserInput(req.body, true);
  if (!Object.keys(errors).length && !Object.keys(value).length) {
    errors.body = 'At least one editable field is required';
  }
  if (Object.keys(errors).length) return sendValidationFailure(res, errors);

  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });
    if (rejectDeveloperChange(req, res, user.rol, value.rol)) return undefined;

    const isSelf = String(user._id) === String(req.user._id);
    if (isSelf && ((value.rol && value.rol !== user.rol) || (value.status && value.status !== user.status))) {
      return res.status(409).json({ success: false, message: 'You cannot change your own role or status' });
    }

    const nextRole = value.rol || user.rol;
    const nextStatus = value.status || user.status;
    if (await isLastActiveDeveloper(user, nextRole, nextStatus)) {
      return res.status(409).json({ success: false, message: 'At least one active developer must remain' });
    }

    const { color, ...account } = value;
    Object.assign(user, account);
    if (color) {
      // El fondo propio taparía el color nuevo.
      if (user.perfil?.fondo && color !== getUserProfile(user).color) user.set('perfil.fondo', undefined);
      user.set('perfil.color', color);
    }
    await user.save();
    req.auditSubject = user.nombre;
    return success(res, publicUser(user), 'User updated');
  } catch (err) {
    return sendDatabaseError(err, res, next);
  }
};

const deactivateUser = async (req, res, next) => {
  if (!validateId(req.params.id, res)) return undefined;

  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });
    if (rejectDeveloperChange(req, res, user.rol)) return undefined;
    if (String(user._id) === String(req.user._id)) {
      return res.status(409).json({ success: false, message: 'You cannot deactivate your own account' });
    }
    if (await isLastActiveDeveloper(user, user.rol, 'inactivo')) {
      return res.status(409).json({ success: false, message: 'At least one active developer must remain' });
    }

    user.status = 'inactivo';
    await user.save();
    req.auditSubject = user.nombre;
    return success(res, publicUser(user), 'User deactivated');
  } catch (err) {
    return sendDatabaseError(err, res, next);
  }
};

module.exports = {
  getUsers, getUserActivity, createUser, updateUser, deactivateUser, validateUserInput,
};

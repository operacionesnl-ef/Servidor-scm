'use strict';

const Agency = require('../models/Agency');
const Subscription = require('../models/Subscription');
const { listAuthSessions, revokeOtherAuthSessions } = require('../services/authSessionService');
const { getOwnActivity } = require('../services/teamActivity');
const { getPushTopics } = require('../utils/notificationCatalog');
const { success } = require('../utils/response');
const { getUserProfile, parseBackground } = require('../utils/userProfile');
const { validateUserInput } = require('./userController');

const EDITABLE_FIELDS = ['telefono', 'perfil', 'mutedPushTopics'];
const ACTIVITY_ITEMS = 6;

function serializeAccount(user) {
  const muted = new Set(user.mutedPushTopics);
  return {
    nombre: user.nombre,
    correo: user.correo,
    telefono: user.telefono || '',
    perfil: getUserProfile(user),
    rol: user.rol,
    createdAt: user.createdAt,
    lastAccessAt: user.autenticacion?.ultimoAcceso,
    pushTopics: getPushTopics(user).map((topic) => ({ topic, enabled: !muted.has(topic) })),
  };
}

/** Agencias activas a su cargo; solo aplica a consultores. */
async function countAgencies(user) {
  if (user.rol !== 'consultor') return null;
  const [principal, auxiliary] = await Promise.all([
    Agency.countDocuments({ status: 'activa', consultantId: user._id }),
    Agency.countDocuments({ status: 'activa', auxiliaryConsultantId: user._id }),
  ]);
  return { principal, auxiliary };
}

async function getProfile(req, res, next) {
  const { user } = req;
  try {
    const [agencies, sessions, devices, activity] = await Promise.all([
      countAgencies(user),
      listAuthSessions(user),
      Subscription.countDocuments({ userId: user._id }),
      getOwnActivity(user, ACTIVITY_ITEMS),
    ]);
    return success(res, {
      account: serializeAccount(user),
      agencies,
      sessions: sessions.map((session) => ({
        id: String(session._id),
        device: session.device || '',
        startedAt: session.createdAt,
        lastActivityAt: session.lastActivityAt,
        current: String(session._id) === String(req.authSession?._id),
      })),
      devices,
      activity,
    }, 'Profile fetched');
  } catch (error) {
    return next(error);
  }
}

/** Cada quien cambia solo su teléfono, su perfil visible y sus avisos; nombre, correo y rol siguen en Control de usuarios. */
async function updateProfile(req, res, next) {
  const { user, body } = req;
  const fields = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
  if (!fields.length || fields.some((field) => !EDITABLE_FIELDS.includes(field))) {
    return res.status(400).json({ success: false, message: 'Solo puedes cambiar tu teléfono, tu color y tus avisos.' });
  }
  if (fields.includes('telefono')) {
    const { errors, value } = validateUserInput({ telefono: body.telefono }, true);
    if (errors.telefono) {
      return res.status(400).json({ success: false, message: 'Escribe un teléfono válido, de 7 a 15 dígitos.' });
    }
    user.telefono = value.telefono;
  }
  if (fields.includes('perfil')) {
    const { perfil } = body;
    const isValid = perfil && typeof perfil === 'object' && !Array.isArray(perfil)
      && Object.keys(perfil).every((field) => ['color', 'fondo'].includes(field));
    const { errors, value } = validateUserInput({ color: perfil?.color }, true);
    if (!isValid || errors.color || !value.color) {
      return res.status(400).json({ success: false, message: 'Elige un color válido.' });
    }
    // `fondo: null` lo quita; si no viene, se queda como estaba.
    if (perfil.fondo !== undefined) {
      const fondo = parseBackground(perfil.fondo);
      if (perfil.fondo !== null && !fondo) {
        return res.status(400).json({ success: false, message: 'Elige un fondo válido.' });
      }
      user.set('perfil.fondo', fondo || undefined);
    }
    user.set('perfil.color', value.color);
  }
  if (fields.includes('mutedPushTopics')) {
    const topics = getPushTopics(user);
    if (!Array.isArray(body.mutedPushTopics) || body.mutedPushTopics.some((topic) => !topics.includes(topic))) {
      return res.status(400).json({ success: false, message: 'Elige temas de avisos válidos.' });
    }
    user.mutedPushTopics = [...new Set(body.mutedPushTopics)];
  }
  try {
    await user.save();
    return success(res, serializeAccount(user), 'Profile updated');
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ success: false, message: 'Ese teléfono ya está registrado en otra cuenta.' });
    }
    return next(error);
  }
}

async function closeOtherSessions(req, res, next) {
  try {
    const closed = await revokeOtherAuthSessions(req.user, req.authSession?._id);
    return success(res, { closed }, 'Sessions closed');
  } catch (error) {
    return next(error);
  }
}

module.exports = { closeOtherSessions, getProfile, updateProfile };

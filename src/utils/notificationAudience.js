'use strict';

const ROLES = ['developer', 'admin', 'user', 'consultor', 'organizador'];
const ADMIN_ROLES = ['admin', 'developer'];

/*
 * A quién va un aviso: 'all' (todos), 'admin' (administradores y developers) o
 * 'targeted' (`targetRoles` y `targetUserIds`; basta cumplir uno). Los personales van aparte.
 */

/** Cuentas activas que reciben el aviso. */
function getRecipientFilter({ audience, targetRoles = [], targetUserIds = [] }) {
  const filter = { status: 'activo' };
  if (audience === 'admin') filter.rol = { $in: ADMIN_ROLES };
  if (audience === 'targeted') filter.$or = [{ rol: { $in: targetRoles } }, { _id: { $in: targetUserIds } }];
  return filter;
}

function isRecipient(user, { audience, targetRoles = [], targetUserIds = [] }) {
  if (audience === 'all') return true;
  if (audience === 'admin') return ADMIN_ROLES.includes(user.rol);
  return audience === 'targeted'
    && (targetRoles.includes(user.rol) || targetUserIds.some((id) => String(id) === String(user._id)));
}

/** Avisos no personales que le tocan a esta persona. */
function getSharedAudiences(user) {
  return [
    { audience: ADMIN_ROLES.includes(user.rol) ? { $in: ['all', 'admin'] } : 'all' },
    { audience: 'targeted', $or: [{ targetRoles: user.rol }, { targetUserIds: user._id }] },
  ];
}

module.exports = { ADMIN_ROLES, ROLES, getRecipientFilter, getSharedAudiences, isRecipient };

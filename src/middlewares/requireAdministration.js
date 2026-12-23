'use strict';

/** Solo admin y developer. A diferencia de requireAdminOrDeveloper, no incluye al rol Organizador. */
module.exports = function requireAdministration(req, res, next) {
  if (!['admin', 'developer'].includes(req.user?.rol)) {
    return res.status(403).json({
      success: false,
      message: 'Se requiere acceso de administrador o developer.',
    });
  }
  return next();
};

const success = (res, data = {}, message = 'OK', statusCode = 200) => {
  return res.status(statusCode).json({ success: true, message, data });
};

const error = (res, message = 'Error', statusCode = 400) => {
  return res.status(statusCode).json({ success: false, message });
};

/** Deja la causa real de un error disponible para la bitácora; el cliente solo recibe el mensaje público. */
const setAuditError = (res, cause) => {
  if (res.locals) res.locals.auditError = cause;
};

module.exports = { success, error, setAuditError };

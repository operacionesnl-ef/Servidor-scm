'use strict';

const DEFAULT_COLOR = '#2563eb';

/** Campos de User que hacen falta para armar su perfil visible. */
const PROFILE_FIELDS = 'perfil color';

/**
 * Cómo se identifica a la persona en todo el sistema (avatar, calendario y avisos).
 * Lo que se agregue a `User.perfil`, como una imagen, se publica desde aquí.
 * `color` fuera de `perfil` es el campo anterior: se lee hasta que la cuenta guarde uno nuevo.
 */
function getUserProfile(user) {
  return { color: user?.perfil?.color || user?.color || DEFAULT_COLOR };
}

module.exports = { DEFAULT_COLOR, PROFILE_FIELDS, getUserProfile };

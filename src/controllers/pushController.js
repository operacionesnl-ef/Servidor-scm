'use strict';

const Subscription = require('../models/Subscription');
const { sendPushToUser } = require('../services/pushNotificationService');

function isHttpsUrl(value) {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

/** Registra este dispositivo a nombre de quien tiene la sesión abierta. */
async function saveSubscription(req, res) {
  const { subscription } = req.body || {};
  if (!isHttpsUrl(subscription?.endpoint) || !subscription.keys?.p256dh || !subscription.keys?.auth) {
    return res.status(400).json({ error: 'Suscripción inválida.' });
  }
  try {
    await Subscription.findOneAndUpdate(
      { endpoint: subscription.endpoint },
      {
        endpoint: subscription.endpoint,
        keys: subscription.keys,
        expirationTime: subscription.expirationTime ?? null,
        userId: req.user._id,
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    return res.status(201).json({ message: 'Dispositivo sincronizado.' });
  } catch (error) {
    console.error('[Push] Error al guardar suscripción:', error);
    return res.status(500).json({ error: 'Error interno del servidor.' });
  }
}

async function deleteSubscription(req, res) {
  const { endpoint } = req.body || {};
  if (typeof endpoint !== 'string' || !endpoint) {
    return res.status(400).json({ error: 'Falta endpoint.' });
  }
  try {
    await Subscription.deleteOne({ endpoint, userId: req.user._id });
    return res.status(200).json({ message: 'Dispositivo removido con éxito.' });
  } catch (error) {
    console.error('[Push] Error al eliminar suscripción:', error);
    return res.status(500).json({ error: 'Error al eliminar dispositivo.' });
  }
}

/** Aviso de prueba a los dispositivos de quien lo pide. */
async function sendTestPush(req, res) {
  const { title, body, url } = req.body || {};
  try {
    const { total, sent } = await sendPushToUser(req.user._id, {
      title: title || 'Notificación',
      body: body || 'Tienes un nuevo evento.',
      url: url || '/dashboard',
      tag: 'prueba',
    });
    if (!total) return res.status(404).json({ message: 'El usuario no tiene dispositivos activos.' });
    if (!sent) {
      return res.status(502).json({ message: 'No se pudo enviar la notificación a ningún dispositivo.' });
    }
    return res.status(200).json({ message: `Enviado a ${sent} de ${total} dispositivos.` });
  } catch (error) {
    console.error('[Push] Error global enviando notificaciones:', error);
    return res.status(500).json({ error: 'Error al despachar notificaciones.' });
  }
}

module.exports = { deleteSubscription, saveSubscription, sendTestPush };

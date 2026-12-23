// Enregistre un événement payé dans l'historique fidélité de la cliente (par email),
// et envoie un mail à l'équipe dès qu'elle atteint 5, 10, 15 ou 20 événements réellement effectués
// (les événements remboursés restent dans l'historique mais ne comptent pas dans le total).
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const { getStore } = require('@netlify/blobs');

exports.handler = async function (event) {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  try {
    const { email, prenom, nom, eventName, paymentIntentId } = JSON.parse(event.body);

    if (!email || !eventName) {
      return { statusCode: 400, body: JSON.stringify({ error: 'Email et événement requis' }) };
    }

    const store = getStore({ name: 'loyalty', siteID: process.env.NETLIFY_SITE_ID, token: process.env.NETLIFY_AUTH_TOKEN });
    const key = email.trim().toLowerCase();

    let record = await store.get(key, { type: 'json' });
    if (!record) {
      record = { email: key, prenom: prenom || '', nom: nom || '', events: [] };
    }

    record.events.push({
      eventName,
      date: new Date().toISOString(),
      paymentIntentId: paymentIntentId || '',
    });

    await store.setJSON(key, record);

    // On ne compte, pour les paliers de fidélité, que les événements qui n'ont pas été remboursés
    const refundChecks = await Promise.all(
      record.events.map(async (ev) => {
        if (!ev.paymentIntentId) return false;
        try {
          const pi = await stripe.paymentIntents.retrieve(ev.paymentIntentId, { expand: ['latest_charge'] });
          return !!(pi.latest_charge && pi.latest_charge.amount_refunded > 0);
        } catch (e) {
          return false;
        }
      })
    );
    const count = refundChecks.filter(refunded => !refunded).length;
    let notified = false;

    const REWARDS = {
      5: 'une pochette cadeau REFLET',
      10: '1 événement offert au choix (dans les 2 prochains mois)',
      15: "l'accès au planning et aux réservations en avance",
      20: 'le Club VIP : goodies offerts, réservation prioritaire et événements exclusifs VIP',
    };
    if (REWARDS[count]) {
      const reward = REWARDS[count];
      const resendKey = process.env.RESEND_API_KEY;
      if (resendKey) {
        await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${resendKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: 'Reflet Fidélité <onboarding@resend.dev>',
            to: 'reflet.events.pm@gmail.com',
            subject: `🎉 ${record.prenom || key} vient d'atteindre ${count} événements !`,
            text: `${record.prenom || ''} ${record.nom || ''} (${key}) vient d'atteindre ${count} événements payés — ${reward} à prévoir !\n\nDernier événement : ${eventName}`,
          }),
        });
        notified = true;
      }
    }

    return {
      statusCode: 200,
      body: JSON.stringify({ count, notified }),
    };
  } catch (err) {
    return {
      statusCode: 500,
      body: JSON.stringify({ error: err.message }),
    };
  }
};

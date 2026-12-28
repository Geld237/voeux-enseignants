/** Comptes individuels de l’équipe programme. */
import { Router } from 'express';
import * as U from '../../lib/users.js';
import { appUrl } from '../../lib/settings.js';

const router = Router();

/* ---------- comptes de l'équipe ---------- */

router.get('/users', (req, res) => res.json({ users: U.listUsers(), me: U.userOfSession(req.cookies?.sid) }));

/** Invite un collègue (ou crée le premier compte, en version installée, à partir de la session actuelle). */
router.post('/users', (req, res) => {
  try {
    if (!U.hasAccounts()) {
      // Premier compte : l'auteur de la demande choisit son mot de passe tout de suite.
      const user = U.createAccount(req.body || {});
      U.linkSession(req.cookies?.sid, user.id);
      return res.json({ users: U.listUsers(), me: user, created: true });
    }
    const { token, expires } = U.invite(req.body || {});
    res.json({ users: U.listUsers(), link: `${appUrl()}/admin/invitation/${token}`, expires });
  } catch (e) {
    res.status(422).json({ error: 'validation', message: e.message });
  }
});
router.delete('/users/:id', (req, res) => {
  const me = U.userOfSession(req.cookies?.sid);
  const id = Number(req.params.id);
  if (me?.id === id) return res.status(422).json({ error: 'validation', message: 'Vous ne pouvez pas supprimer votre propre compte.' });
  if (U.listUsers().filter((u) => u.active && u.id !== id).length === 0) return res.status(422).json({ error: 'validation', message: 'Il doit rester au moins un compte actif.' });
  U.removeUser(id);
  res.json({ users: U.listUsers() });
});
/** Mot de passe oublié par un collègue : un membre de l'équipe lui en donne un nouveau (à changer ensuite). */
router.put('/users/:id/password', (req, res, next) => {
  if (!/^\d+$/.test(req.params.id)) return next(); // « me » : route suivante
  const me = U.userOfSession(req.cookies?.sid);
  const id = Number(req.params.id);
  if (!me) return res.status(409).json({ error: 'validation', message: 'Session sans compte : reconnectez-vous avec votre adresse e-mail.' });
  if (me.id === id) return res.status(422).json({ error: 'validation', message: 'Pour votre propre compte, utilisez « Changer mon mot de passe ».' });
  try {
    U.resetPasswordOf(id, req.body?.password);
  } catch (e) {
    return res.status(422).json({ error: 'validation', message: e.message });
  }
  res.json({ ok: true, users: U.listUsers() });
});
router.put('/users/me/password', (req, res) => {
  const me = U.userOfSession(req.cookies?.sid);
  if (!me) return res.status(409).json({ error: 'validation', message: 'Session sans compte : reconnectez-vous avec votre adresse e-mail.' });
  try {
    // les autres sessions de ce compte sont fermées ; celle-ci reste ouverte
    U.changePassword(me.id, req.body?.current, req.body?.next, req.cookies?.sid);
    res.json({ ok: true });
  } catch (e) {
    res.status(422).json({ error: 'validation', message: e.message });
  }
});
/** Mon compte : nom et adresse e-mail de connexion (mot de passe actuel demandé). */
router.put('/users/me', (req, res) => {
  const me = U.userOfSession(req.cookies?.sid);
  if (!me) return res.status(409).json({ error: 'validation', message: 'Session sans compte : reconnectez-vous avec votre adresse e-mail.' });
  try {
    const user = U.updateProfile(me.id, { email: req.body?.email, name: req.body?.name, current: req.body?.current });
    res.json({ ok: true, user, users: U.listUsers() });
  } catch (e) {
    res.status(422).json({ error: 'validation', message: e.message });
  }
});

export default router;

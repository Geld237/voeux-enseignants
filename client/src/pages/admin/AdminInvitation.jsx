/** Invitation d'un collègue de l'équipe programme : il choisit son mot de passe. */
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, errorMessage } from '../../api.js';
import { Alert, Button, Card, CenteredPage, Field, Spinner, inputClass } from '../../components/ui.jsx';

export default function AdminInvitation() {
  const { token } = useParams();
  const navigate = useNavigate();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api('GET', `/api/auth/invitation/${encodeURIComponent(token)}`).then(setInfo).catch((e) => setError(errorMessage(e))); }, [token]);

  async function submit(e) {
    e.preventDefault();
    setError(null);
    if (password !== confirm) return setError('Les deux mots de passe ne correspondent pas.');
    setBusy(true);
    try {
      await api('POST', `/api/auth/invitation/${encodeURIComponent(token)}`, { password });
      navigate('/admin', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <CenteredPage>
      <div className="mb-6 text-center">
        <img src="/apple-touch-icon.png" alt="" className="mx-auto mb-4 size-20 rounded-[18px] shadow-md" />
        <h1 className="text-[28px] font-bold tracking-tight">Rejoindre l’équipe programme</h1>
        {info && <p className="mt-1 text-[15px] text-slate-500">{info.name ? `${info.name} — ` : ''}{info.email}</p>}
      </div>
      {!info && !error && <div className="flex justify-center"><Spinner /></div>}
      {!info && error && <Alert tone="error">{error}</Alert>}
      {info && (
        <Card className="p-5">
          <form onSubmit={submit} className="space-y-4">
            <input type="email" autoComplete="username" value={info.email} readOnly hidden />
            <Field label="Choisissez votre mot de passe (10 caractères minimum)">
              <input type="password" autoComplete="new-password" className={inputClass(!!error)} value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
            </Field>
            <Field label="Confirmer le mot de passe">
              <input type="password" autoComplete="new-password" className={inputClass(!!error)} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </Field>
            {error && <Alert tone="error">{error}</Alert>}
            <Button type="submit" size="lg" className="w-full" disabled={busy || !password}>{busy ? 'Un instant…' : 'Créer mon compte'}</Button>
            <p className="text-[13px] text-slate-500">Vous vous connecterez ensuite avec {info.email} et ce mot de passe.</p>
          </form>
        </Card>
      )}
    </CenteredPage>
  );
}

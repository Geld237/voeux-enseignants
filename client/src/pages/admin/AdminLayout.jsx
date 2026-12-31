/**
 * Espace « Équipe programme ».
 * Grand écran : onglets en haut, regroupés (sous-onglets sous la barre). Téléphone : barre d'onglets en bas.
 * Gère aussi la connexion, la création du mot de passe au premier lancement et
 * le bandeau de mise à jour du logiciel de bureau.
 */
import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { api, errorMessage, getSeenVersion, REMOTE_CHANGE, SESSION_EXPIRED } from '../../api.js';
import { Alert, Button, Card, CenteredPage, Field, Spinner, inputClass } from '../../components/ui.jsx';
import { Icon } from './icons.jsx';

/**
 * Onglets regroupés par étape du travail ; les écrans d'un même groupe sont des sous-onglets.
 * Répartition et Emploi du temps restent seuls : ce sont de grands tableaux qui ont besoin de toute la largeur.
 */
export const GROUPS = [
  { key: 'enseignants', label: 'Enseignants', short: 'Enseignants', icon: 'people',
    pages: [{ to: 'enseignants', label: 'Suivi des réponses', icon: 'people' }, { to: 'messages', label: 'Messages', icon: 'envelope' }] },
  { key: 'repartition', label: 'Répartition', short: 'Répartition', icon: 'table', pages: [{ to: 'repartition', label: 'Répartition' }] },
  { key: 'organisation', label: 'Organisation', short: 'Organisation', icon: 'calendar',
    pages: [{ to: 'calendrier', label: 'Calendrier', icon: 'calendar' }, { to: 'groupes', label: 'Groupes', icon: 'groups' }, { to: 'salles', label: 'Salles', icon: 'door' }] },
  { key: 'edt', label: 'Emploi du temps', short: 'EDT', icon: 'clock', pages: [{ to: 'emploi-du-temps', label: 'Emploi du temps' }] },
  { key: 'hyperplanning', label: 'Hyperplanning', short: 'Export', icon: 'export', pages: [{ to: 'hyperplanning', label: 'Hyperplanning' }] },
  { key: 'reglages', label: 'Réglages', short: 'Réglages', icon: 'gear', pages: [{ to: 'reglages', label: 'Réglages' }], menuOnly: true },
];
const pageOf = (pathname) => pathname.replace(/^\/admin\/?/, '').split('/')[0];
const groupOf = (pathname) => GROUPS.find((g) => g.pages.some((p) => p.to === pageOf(pathname)));

export default function AdminLayout() {
  const [auth, setAuth] = useState(null);
  const [campaign, setCampaign] = useState(null);
  const [dirty, setDirty] = useState(false); // modifications non enregistrées dans l'onglet courant
  const location = useLocation();
  // emploi du temps : la grille prend tout l'écran (marges réduites)
  const tight = location.pathname.includes('/emploi-du-temps');
  const group = groupOf(location.pathname);
  useEffect(() => {
    const warn = (e) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  /** À appeler avant de quitter l'onglet : demande confirmation s'il reste des modifications. */
  const confirmLeave = useCallback(() => {
    if (!dirty) return true;
    const ok = window.confirm('Vous avez des modifications non enregistrées. Les abandonner ?');
    if (ok) setDirty(false);
    return ok;
  }, [dirty]);
  const guard = (e) => {
    if (!confirmLeave()) e.preventDefault();
  };

  const loadCampaign = useCallback(() => api('GET', '/api/admin/campaign').then((r) => setCampaign(r.campaign)).catch(() => {}), []);
  const loadAuth = useCallback(() => api('GET', '/api/auth/admin').then(setAuth).catch(() => setAuth({ admin: false })), []);
  // Session expirée pendant le travail : retour à l'écran de connexion (sans perdre la page en cours).
  useEffect(() => {
    const onExpired = () => loadAuth();
    window.addEventListener(SESSION_EXPIRED, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED, onExpired);
  }, [loadAuth]);
  useEffect(() => {
    loadAuth();
  }, [loadAuth]);
  useEffect(() => {
    if (auth?.admin) loadCampaign();
  }, [auth, loadCampaign]);

  // Menus du logiciel installé : aller à un écran (Affichage › …, Ctrl+1…8), Rechercher (Ctrl+F).
  const navigate = useNavigate();
  useEffect(() => {
    if (!window.desktop?.onNavigate) return undefined;
    const off1 = window.desktop.onNavigate((route) => navigate(route));
    const off2 = window.desktop.onFind?.(() => document.querySelector('input[type="search"], input[data-search]')?.focus());
    return () => { off1?.(); off2?.(); };
  }, [navigate]);

  // Travail à plusieurs : toutes les 4 s, on regarde si un collègue a modifié quelque chose ; si oui, les écrans
  // se rechargent tout seuls (sauf formulaire en cours de saisie ici : bandeau). Rien à « enregistrer » :
  // chaque modification est écrite sur le serveur immédiatement.
  const [remote, setRemote] = useState(false);
  const [unsent, setUnsent] = useState(null); // logiciel installé : modifications pas encore envoyées à l'autre poste
  const [net, setNet] = useState(null); // travail à deux en réseau : rôle, poste hors ligne, changements en attente
  const [syncing, setSyncing] = useState(false); // dossier partagé : « Mettre à jour » en cours
  useEffect(() => {
    if (!auth?.admin) return undefined;
    const tick = async () => {
      if (document.hidden) return;
      const before = getSeenVersion();
      const r = await api('GET', '/api/admin/changes').catch(() => null);
      if (r && typeof r.unsent === 'number') setUnsent(r.unsent);
      if (r) setNet(r.net || null);
      if (!r || !before || r.version === before) return;
      if (dirty) setRemote(true);
      else {
        window.dispatchEvent(new CustomEvent(REMOTE_CHANGE, { detail: r }));
        loadCampaign();
      }
    };
    tick();
    const id = setInterval(tick, 4_000);
    const onVisible = () => { if (!document.hidden) tick(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVisible); };
  }, [auth, dirty, loadCampaign]);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

  // Logiciel de bureau : fond des boutons de la fenêtre = blanc de la barre (connecté) ou gris de la page (connexion).
  useEffect(() => {
    window.desktop?.setTitleBarColor?.(auth?.admin ? '#ffffff' : '#f2f2f7');
    return () => window.desktop?.setTitleBarColor?.('#f2f2f7');
  }, [auth?.admin]);

  if (!auth) return <CenteredPage><div className="flex justify-center"><Spinner /></div></CenteredPage>;
  if (!auth.admin) return <AdminLogin auth={auth} onLogged={loadAuth} />;

  async function logout() {
    await api('POST', '/api/auth/logout').catch(() => {});
    setAuth({ admin: false, needsSetup: false });
  }

  return (
    <div className="min-h-dvh">
      {/* Barre du haut : application, onglets, compte (ordinateur) */}
      <header className="app-bar sticky top-0 z-30 hidden border-b border-slate-200 bg-white md:block">
        <div className="mx-auto flex h-11 max-w-[1680px] items-center gap-4 px-4">
          {/* logo et nom : retour aux vœux des enseignants (suivi des réponses) */}
          <Link to="/admin/enseignants" onClick={guard} className="flex shrink-0 items-center gap-2" title={`Vœux des enseignants${campaign?.label ? ` — ${campaign.label}` : ''}`}>
            <img src="/icon-64.png" alt="" className="size-6 rounded-[6px]" />
            <span className="text-[14px] font-semibold text-slate-900">Vœux enseignants</span>
          </Link>
          <nav className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label="Sections">
            {GROUPS.filter((g) => !g.menuOnly).map((g) => {
              const active = group?.key === g.key;
              return (
                <Link key={g.key} to={g.pages[0].to} onClick={guard} aria-current={active ? 'page' : undefined}
                  title={g.pages.length > 1 ? g.pages.map((p) => p.label).join(' · ') : g.label}
                  className={`flex shrink-0 items-center gap-2 rounded-md px-3 py-1.5 text-[13.5px] font-medium transition-colors ${
                    active ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'}`}>
                  <Icon name={g.icon} className="size-4" />
                  <span>{g.label}</span>
                </Link>
              );
            })}
          </nav>
          {net?.role === 'poste' && (
            <Link to="/admin/reglages#reseau" onClick={guard}
              title={net.online ? 'Relié au serveur' : 'Serveur injoignable : vous travaillez sur la copie de ce poste ; vos modifications partiront au serveur dès son retour.'}
              className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-[12.5px] font-semibold ${net.online ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-100 text-amber-900 hover:bg-amber-200'}`}>
              <Icon name="export" className="size-3.5" />
              <span>{net.online ? 'Relié au serveur' : `Hors ligne${net.pending ? ` · ${net.pending} en attente` : ''}`}</span>
            </Link>
          )}
          {net?.role === 'dossier' && (
            <button type="button" disabled={syncing}
              onClick={async () => {
                setSyncing(true);
                try { await api('POST', '/api/admin/network/folder-sync'); } catch (e) { window.alert(errorMessage(e)); }
                setSyncing(false);
                window.dispatchEvent(new Event(REMOTE_CHANGE)); loadCampaign();
              }}
              title={net.error ? `Dossier partagé inaccessible : ${net.error}` : `Dossier partagé : les modifications circulent toutes les 20 s.${net.last ? ` Dernière mise à jour à ${new Date(net.last.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}.` : ''} Cliquer : mettre à jour maintenant.`}
              className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-[12.5px] font-semibold ${net.error ? 'bg-red-100 text-red-900' : net.pending || !net.upToDate || net.conflicts ? 'bg-amber-100 text-amber-900 hover:bg-amber-200' : 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100'}`}>
              <Icon name="export" className={`size-3.5 ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? 'Mise à jour…' : net.error ? 'Dossier inaccessible' : net.conflicts ? `${net.conflicts} à vérifier` : net.pending ? `${net.pending} à partager · Mettre à jour` : !net.upToDate ? 'Nouveautés · Mettre à jour' : 'À jour'}</span>
            </button>
          )}
          {net?.role === 'serveur' && (
            <Link to="/admin/reglages#reseau" onClick={guard}
              title="Cet ordinateur est le serveur : vos collègues s'y connectent depuis le réseau de l'université."
              className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-[12.5px] font-semibold ${net.conflicts ? 'bg-amber-100 text-amber-900 hover:bg-amber-200' : 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100'}`}>
              <Icon name="export" className="size-3.5" />
              <span>{net.conflicts ? `Serveur · ${net.conflicts} à vérifier` : 'Serveur'}</span>
            </Link>
          )}
          {auth.localOnly && !net && (
            <Link to="/admin/reglages#passer-la-main" onClick={guard}
              title="Les données sont sur cet ordinateur. Pour que votre collègue ait vos modifications : Réglages › Passer la main."
              className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-[12.5px] font-semibold ${unsent ? 'bg-amber-100 text-amber-900 hover:bg-amber-200' : 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100'}`}>
              <Icon name="export" className="size-3.5" />
              <span className="hidden 2xl:inline">{unsent ? `${unsent} modif. à envoyer` : 'Sur cet ordinateur'}</span>
              <span className="2xl:hidden">{unsent ? unsent : '✓'}</span>
            </Link>
          )}
          <UserMenu auth={auth} onLogout={logout} onChanged={loadAuth} />
        </div>
      </header>
      {/* Barre du haut (téléphone) */}
      <header className="app-bar ios-bar hairline-b sticky top-0 z-20 md:hidden">
        <div className="flex items-center justify-between gap-3 px-4 py-2.5">
          <p className="truncate text-[15px] font-semibold">{campaign?.label || 'Équipe programme'}</p>
          <button type="button" onClick={() => window.confirm('Se déconnecter ?') && logout()} className="min-h-11 shrink-0 px-2 text-[15px] text-blue-900">Déconnexion</button>
        </div>
      </header>

      <div className={`min-w-0 pb-24 ${tight ? 'md:pb-1' : 'md:pb-10'}`}>
        <UpdateBanner />
        <main className={`mx-auto max-w-[1680px] space-y-5 px-4 pt-5 ${tight ? 'md:px-3 md:pt-1.5' : 'md:px-6 md:pt-6'}`}>
          {group && group.pages.length > 1 && (
            <nav className="mb-2 flex gap-1 overflow-x-auto border-b border-slate-200 print:hidden" aria-label={`Sous-onglets ${group.label}`}>
              {group.pages.map((p) => (
                <NavLink key={p.to} to={p.to} onClick={guard}
                  className={({ isActive }) => `-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-3 pb-2 pt-1 text-[14px] font-medium transition-colors ${
                    isActive ? 'border-blue-900 text-blue-900' : 'border-transparent text-slate-500 hover:text-slate-900'}`}>
                  {p.icon && <Icon name={p.icon} className="size-4" />}
                  {p.label}
                </NavLink>
              ))}
            </nav>
          )}
          {remote && (
            <Alert tone="info" title="Un collègue a modifié des données">
              Enregistrez ou abandonnez vos modifications en cours, puis actualisez pour voir les siennes.
              <div className="mt-2"><Button size="sm" variant="secondary" onClick={() => { setRemote(false); window.dispatchEvent(new Event(REMOTE_CHANGE)); loadCampaign(); }}>Actualiser</Button></div>
            </Alert>
          )}
          <Outlet context={{ campaign, reloadCampaign: loadCampaign, setDirty, confirmLeave, localOnly: Boolean(auth.localOnly) }} />
        </main>
      </div>

      {/* Barre d'onglets iOS (téléphone) */}
      <nav className="ios-bar hairline-t fixed inset-x-0 bottom-0 z-20 flex justify-around pt-1.5 pb-[max(env(safe-area-inset-bottom),8px)] md:hidden" aria-label="Sections">
        {GROUPS.map((g) => (
          <Link key={g.key} to={g.pages[0].to} onClick={guard} aria-current={group?.key === g.key ? 'page' : undefined}
            className={`flex min-h-11 min-w-0 flex-1 flex-col items-center gap-0.5 text-[10px] font-medium ${group?.key === g.key ? 'text-blue-900' : 'text-slate-400'}`}>
            <Icon name={g.icon} className="size-6" />
            <span className="truncate">{g.short}</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}

/** Menu du compte (en haut à droite) : qui est connecté, page enseignants, déconnexion. */
function UserMenu({ auth, onLogout, onChanged }) {
  const [open, setOpen] = useState(false);
  const [account, setAccount] = useState(false);
  useEffect(() => {
    if (!open) return undefined;
    const close = () => setOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [open]);
  const who = auth.user?.name || auth.user?.email || 'Équipe programme';
  const initials = who.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join('');
  return (
    <div className="relative shrink-0">
      <button type="button" onClick={(e) => { e.stopPropagation(); setOpen(!open); }} aria-haspopup="menu" aria-expanded={open}
        className="flex items-center gap-2 rounded-full py-1 pr-2 pl-1 hover:bg-slate-100">
        <span className="grid size-7 place-items-center rounded-full bg-blue-900 text-[11px] font-semibold text-white">{initials}</span>
        <span className="hidden max-w-40 truncate text-[13px] text-slate-700 lg:inline">{who}</span>
      </button>
      {open && (
        <div role="menu" className="absolute right-0 mt-1 w-60 rounded-lg border border-slate-200 bg-white p-1 text-[13px] shadow-lg">
          {auth.user && <div className="px-3 py-2 text-slate-500"><div className="font-medium text-slate-800">{auth.user.name || '—'}</div>{auth.user.email}</div>}
          <button type="button" onClick={() => { setOpen(false); setAccount(true); }} className="block w-full rounded-md px-3 py-1.5 text-left hover:bg-slate-100">
            Mon compte et mot de passe
          </button>
          <Link to="/admin/reglages" className="block rounded-md px-3 py-1.5 hover:bg-slate-100">Réglages et comptes</Link>
          <Link to="/" className="block rounded-md px-3 py-1.5 hover:bg-slate-100">Page d’accueil enseignants</Link>
          <div className="my-1 border-t border-slate-200" />
          <button type="button" onClick={onLogout} className="block w-full rounded-md px-3 py-1.5 text-left text-red-700 hover:bg-red-50">Se déconnecter</button>
        </div>
      )}
      {account && <AccountDialog auth={auth} onClose={() => setAccount(false)} onChanged={onChanged} />}
    </div>
  );
}

/**
 * Mon compte : nom, adresse e-mail de connexion et mot de passe, modifiables une fois connecté
 * (ex. compte créé avec la mauvaise adresse). Le mot de passe actuel est demandé pour toute modification.
 * Sans comptes (mot de passe unique de l'équipe) : seulement le mot de passe.
 */
function AccountDialog({ auth, onClose, onChanged }) {
  const u = auth.user;
  const [form, setForm] = useState({ name: u?.name || '', email: u?.email || '', current: '', next: '', confirm: '' });
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (p) => setForm((f) => ({ ...f, ...p }));
  const min = u ? 10 : 8;
  const identityChanged = u && (form.name.trim() !== (u.name || '') || form.email.trim().toLowerCase() !== u.email);
  const pwWanted = form.next.length > 0;
  const pwError = pwWanted && (form.next.length < min ? `${min} caractères minimum.` : form.next !== form.confirm ? 'Les deux saisies ne sont pas identiques.' : null);
  const can = form.current && (identityChanged || pwWanted) && !pwError && !busy;
  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      if (identityChanged) await api('PUT', '/api/admin/users/me', { name: form.name, email: form.email, current: form.current });
      if (pwWanted) {
        if (u) await api('PUT', '/api/admin/users/me/password', { current: form.current, next: form.next });
        else await api('PUT', '/api/admin/password', { current: form.current, next: form.next });
      }
      await onChanged();
      setMsg({ ok: true, text: `${identityChanged ? 'Compte mis à jour' : ''}${identityChanged && pwWanted ? ' et ' : ''}${pwWanted ? `${identityChanged ? 'm' : 'M'}ot de passe changé` : ''}. ${pwWanted ? 'Vos autres connexions ont été fermées.' : ''}` });
      set({ current: '', next: '', confirm: '' });
    } catch (e) {
      setMsg({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-900/40 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Mon compte" className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Mon compte</h2>
            <p className="text-[13px] text-slate-500">{u ? 'L’adresse e-mail sert à vous connecter ; le code « Mot de passe oublié » du compte principal part à l’adresse de récupération.' : 'Mot de passe unique de l’espace équipe programme.'}</p>
          </div>
          <button type="button" className="rounded-full px-2 text-xl leading-none text-slate-500 hover:bg-slate-100" onClick={onClose} aria-label="Fermer">×</button>
        </div>
        {u && (
          <>
            <Field label="Nom"><input className={inputClass(false)} value={form.name} onChange={(e) => set({ name: e.target.value })} autoComplete="name" /></Field>
            <Field label="Adresse e-mail de connexion"><input type="email" className={inputClass(false)} value={form.email} onChange={(e) => set({ email: e.target.value })} autoComplete="username" /></Field>
          </>
        )}
        <Field label="Nouveau mot de passe" hint={`Facultatif — ${min} caractères minimum`}>
          <input type="password" className={inputClass(Boolean(pwError))} value={form.next} onChange={(e) => set({ next: e.target.value })} autoComplete="new-password" />
        </Field>
        {pwWanted && (
          <Field label="Nouveau mot de passe, encore une fois" error={pwError}>
            <input type="password" className={inputClass(Boolean(pwError))} value={form.confirm} onChange={(e) => set({ confirm: e.target.value })} autoComplete="new-password" />
          </Field>
        )}
        <Field label="Mot de passe actuel" hint="Demandé pour enregistrer une modification">
          <input type="password" className={inputClass(false)} value={form.current} onChange={(e) => set({ current: e.target.value })} autoComplete="current-password" />
        </Field>
        {msg && <Alert tone={msg.ok ? 'success' : 'error'}>{msg.text}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Fermer</Button>
          <Button disabled={!can} onClick={save}>{busy ? 'Enregistrement…' : 'Enregistrer'}</Button>
        </div>
      </div>
    </div>
  );
}

/** Bandeau de mise à jour (logiciel de bureau uniquement). */
function UpdateBanner() {
  const [state, setState] = useState(null);
  const [hideError, setHideError] = useState(false);
  useEffect(() => {
    if (!window.desktop) return undefined;
    window.desktop.info().then((i) => setState(i.update));
    return window.desktop.onUpdate(setState);
  }, []);
  if (!state || !['downloading', 'ready', 'manual', 'error'].includes(state.status)) return null;
  if (state.status === 'error') {
    if (hideError) return null;
    // « fetch failed » : pas d'accès à GitHub (hors ligne, réseau de l'université, proxy, antivirus) — mise à jour à la main
    const net = /fetch failed|net::|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|getaddrinfo|socket|network/i.test(state.message || '');
    return (
      <div className="mx-auto max-w-6xl px-4 pt-4 md:px-8">
        <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-amber-50 px-4 py-3 ring-1 ring-amber-200">
          <p className="min-w-0 flex-1 text-[13.5px] text-amber-950">
            {net ? 'Recherche de mise à jour impossible : pas d’accès au site des versions (hors ligne, réseau qui le bloque, proxy ou antivirus).' : 'La mise à jour automatique n’a pas abouti.'}
            {' '}Vous pouvez réessayer, ou télécharger la dernière version et l’installer par-dessus (vos données sont conservées).
            <span className="block text-[11.5px] text-amber-800/80">Détail : {state.message}</span>
          </p>
          <Button size="sm" variant="secondary" onClick={() => window.desktop.checkUpdates()}>Réessayer</Button>
          <Button size="sm" onClick={() => window.desktop.openDownloadPage()}>Télécharger la dernière version</Button>
          <button type="button" className="px-1 text-[13px] text-amber-900/70 hover:text-amber-950" aria-label="Masquer" onClick={() => setHideError(true)}>✕</button>
        </div>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-6xl px-4 pt-4 md:px-8">
      <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-white px-4 py-3 shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
        <span className="grid size-8 place-items-center rounded-full bg-blue-900 text-white"><Icon name="arrowDown" className="size-4" /></span>
        <p className="min-w-0 flex-1 text-[14px]">
          {state.status === 'ready'
            ? <>La version <strong>{state.version}</strong> est prête. Elle s&apos;installera au prochain redémarrage.</>
            : state.status === 'manual'
              ? <>La version <strong>{state.version}</strong> est disponible. Téléchargez-la puis remplacez l&apos;application (vos données sont conservées).</>
              : <>Téléchargement de la version {state.version}{state.percent ? ` — ${state.percent} %` : '…'}</>}
        </p>
        {state.status === 'ready' && <Button size="sm" onClick={() => window.desktop.installUpdate()}>Redémarrer maintenant</Button>}
        {state.status === 'manual' && <Button size="sm" onClick={() => window.desktop.openDownloadPage()}>Télécharger</Button>}
      </div>
    </div>
  );
}

function AdminLogin({ auth, onLogged }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [recover, setRecover] = useState(false); // mot de passe oublié
  const [here, setHere] = useState(false); // réinitialisation depuis cet ordinateur, sans e-mail
  const byMail = recover && auth.mailReset && !auth.cloud && !here; // code reçu par e-mail
  const localSingle = recover && !byMail && auth.desktop && !auth.cloud && !auth.accounts; // mot de passe unique, depuis ce poste
  // Connexion à l'ordinateur-serveur depuis le réseau : pas de réinitialisation « depuis cet ordinateur » possible ici.
  const fromNetwork = auth.desktop && auth.onThisComputer === false;
  const askColleague = recover && !byMail && fromNetwork;
  const [codeSent, setCodeSent] = useState(false);
  const [resetCode, setResetCode] = useState('');
  const setup = auth.needsSetup || recover;
  const cloudSetup = (auth.needsSetup && auth.cloud) || (recover && auth.cloud); // code d'installation / de secours
  const withEmail = auth.accounts || cloudSetup || (recover && !localSingle);

  async function submit(e) {
    e.preventDefault();
    setError(null);
    if (byMail && !codeSent) {
      setBusy(true);
      try {
        await api('POST', '/api/auth/password-reset/request', { email });
        setCodeSent(true);
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (setup && password !== confirm) return setError('Les deux mots de passe ne correspondent pas.');
    setBusy(true);
    try {
      if (byMail) await api('POST', '/api/auth/password-reset/confirm', { email, code: resetCode, password });
      else if (localSingle) await api('POST', '/api/auth/admin-recover', { password });
      else if (recover) await api('POST', '/api/auth/account-recover', { code, name, email, password });
      else if (cloudSetup) await api('POST', '/api/auth/account-setup', { code, name, email, password });
      else await api('POST', setup ? '/api/auth/admin-setup' : '/api/auth/admin-login', withEmail ? { email, password } : { password });
      onLogged();
    } catch (err) {
      const c = err.body?.error;
      setError(c === 'bad_password' ? 'Mot de passe incorrect.' : c === 'bad_credentials' ? 'Adresse e-mail ou mot de passe incorrect.'
        : c === 'local_only_admin' ? 'L’espace équipe du logiciel installé ne s’ouvre que sur son ordinateur. Pour travailler à plusieurs, utilisez l’espace en ligne.'
        : c === 'local_only' ? 'Le mot de passe doit être créé depuis l’ordinateur où le logiciel est installé.' : errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <CenteredPage>
      <div className="mb-6 text-center">
        <img src="/apple-touch-icon.png" alt="" className="mx-auto mb-4 size-20 rounded-[18px] shadow-md" />
        <h1 className="text-[28px] font-bold tracking-tight">{recover ? 'Mot de passe oublié' : setup ? 'Bienvenue' : 'Équipe programme'}</h1>
        <p className="mt-1 text-[15px] text-slate-500">
          {byMail ? (codeSent ? 'Si cette adresse correspond à un compte, un code à 6 chiffres vient d’être envoyé (valable 15 minutes). Pour le compte principal, il arrive à l’adresse de récupération du responsable.' : 'Indiquez l’adresse e-mail de votre compte : vous recevrez un code pour choisir un nouveau mot de passe (compte principal : le code arrive à l’adresse de récupération du responsable).')
            : recover ? (auth.cloud ? 'Avec le code de secours, choisissez un nouveau mot de passe.' : 'Depuis cet ordinateur, choisissez un nouveau mot de passe.')
            : cloudSetup ? 'Créez le premier compte de l’équipe. Vous inviterez ensuite vos collègues depuis Réglages.'
            : setup ? 'Créez le mot de passe qui protégera l’espace de gestion.' : 'Répartition, calendrier, groupes, salles et suivi des fiches.'}
        </p>
      </div>
      {askColleague ? (
        <Card className="space-y-4 p-5">
          <Alert tone="info" title="Demandez un nouveau mot de passe à un collègue">
            Un membre de l’équipe connecté au logiciel peut vous en donner un nouveau : Réglages › Comptes de l’équipe programme ›
            « Nouveau mot de passe » à côté de votre compte. Vous pourrez ensuite le changer (Réglages › Changer mon mot de passe).
            {' '}Si l’envoi des e-mails est réglé sur le serveur, vous recevrez plutôt un code par e-mail.
          </Alert>
          <button type="button" className="w-full text-center text-[14px] text-blue-900 hover:underline" onClick={() => { setRecover(false); setError(null); }}>Retour à la connexion</button>
        </Card>
      ) : setup && !recover && !auth.canSetup && !cloudSetup ? (
        <Alert tone="warning" title={auth.desktop ? 'Configuration à terminer sur le poste principal' : 'Mot de passe à définir sur le serveur'}>
          {auth.desktop
            ? 'Ouvrez le logiciel sur l’ordinateur où il est installé pour créer le mot de passe.'
            : 'Définissez la variable ADMIN_PASSWORD dans le fichier .env du serveur, puis redémarrez-le.'}
        </Alert>
      ) : (
        <Card className="p-5">
          <form onSubmit={submit} className="space-y-4">
            {cloudSetup && (
              <>
                <Field label={recover ? 'Code de secours' : 'Code d’installation'} hint="À lire dans Cloudflare › Compute › Workers › voeux-enseignants › Settings › Variables (SETUP_CODE).">
                  <input className={`${inputClass(!!error)} font-mono`} value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoFocus />
                </Field>
                <Field label={recover ? 'Votre nom (si nouveau compte)' : 'Votre nom'}>
                  <input className={inputClass(false)} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
                </Field>
              </>
            )}
            {withEmail && (
              <Field label="Adresse e-mail">
                <input type="email" autoComplete="username" className={inputClass(!!error)} value={email} onChange={(e) => setEmail(e.target.value)} autoFocus={!cloudSetup} />
              </Field>
            )}
            {byMail && codeSent && (
              <Field label="Code reçu par e-mail" hint={<button type="button" className="text-blue-900 hover:underline" onClick={() => { setCodeSent(false); setResetCode(''); setError(null); }}>Pas reçu ? Renvoyer un code</button>}>
                <input inputMode="numeric" maxLength={6} className={`${inputClass(!!error)} font-mono tracking-[0.3em]`} value={resetCode} onChange={(e) => setResetCode(e.target.value.replace(/\D/g, ''))} autoComplete="one-time-code" autoFocus />
              </Field>
            )}
            {!(byMail && !codeSent) && <>
            <Field label={setup ? `Nouveau mot de passe (${(cloudSetup || recover) && auth.accounts ? 10 : 8} caractères minimum)` : 'Mot de passe'}>
              <input type="password" autoComplete={setup ? 'new-password' : 'current-password'} className={inputClass(!!error)} value={password}
                onChange={(e) => setPassword(e.target.value)} autoFocus={!withEmail} />
            </Field>
            {setup && (
              <Field label="Confirmer le mot de passe">
                <input type="password" autoComplete="new-password" className={inputClass(!!error)} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
              </Field>
            )}
            </>}
            {error && <Alert tone="error">{error}</Alert>}
            {auth.demoPassword && <Alert tone="warning">Mode démonstration : le mot de passe est <strong>demo</strong>.</Alert>}
            <Button type="submit" size="lg" disabled={busy || (withEmail && !email) || (byMail ? codeSent && (resetCode.length !== 6 || !password) : !password || (cloudSetup && !code))} className="w-full">
              {busy ? 'Un instant…' : byMail && !codeSent ? 'Recevoir un code par e-mail' : recover ? 'Changer le mot de passe' : setup ? 'Créer et continuer' : 'Se connecter'}
            </Button>
            {byMail && fromNetwork && (
              <p className="text-center text-[13px] text-slate-500">Pas d’accès à cette boîte e-mail ? Demandez à un collègue de l’équipe de vous donner un nouveau mot de passe (Réglages › Comptes).</p>
            )}
            {byMail && auth.desktop && !fromNetwork && (
              <button type="button" className="w-full text-center text-[14px] text-blue-900 hover:underline" onClick={() => { setHere(true); setError(null); }}>
                Pas d’accès à l’e-mail ? Choisir un nouveau mot de passe depuis cet ordinateur
              </button>
            )}
            {(auth.accounts || auth.mailReset || (auth.desktop && !auth.cloud)) && (
              <button type="button" className="w-full text-center text-[14px] text-blue-900 hover:underline" onClick={() => { setRecover(!recover); setHere(false); setCodeSent(false); setResetCode(''); setError(null); }}>
                {recover ? 'Retour à la connexion' : 'Mot de passe oublié ?'}
              </button>
            )}
          </form>
        </Card>
      )}
    </CenteredPage>
  );
}

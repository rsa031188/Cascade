import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

export function AuthModal() {
  const [mode, setMode] = useState(() => window.CASCADE_UI?.authMode || 'login');
  const [open, setOpen] = useState(() => window.CASCADE_UI?.authOpen === true);
  const [inviteInfo, setInviteInfo] = useState(() => window.CASCADE_UI?.authInviteInfo || '');
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);

  useEffect(() => {
    const backdrop = document.getElementById('authModal');
    const show = () => {
      setMode(window.CASCADE_UI?.authMode || 'login');
      setInviteInfo(window.CASCADE_UI?.authInviteInfo || '');
      setError('');
      setOpen(true);
      if (backdrop) backdrop.style.display = 'grid';
    };
    const hide = () => {
      setOpen(false);
      setPassword('');
      if (backdrop) backdrop.style.display = 'none';
    };
    const syncMode = event => { setMode(event.detail?.mode || 'login'); setError(''); };
    const syncInvite = event => setInviteInfo(event.detail?.text || '');
    window.addEventListener('cascade:auth-open', show);
    window.addEventListener('cascade:auth-close', hide);
    window.addEventListener('cascade:auth-mode', syncMode);
    window.addEventListener('cascade:auth-invite', syncInvite);
    if (window.CASCADE_UI?.authOpen) show();
    return () => {
      window.removeEventListener('cascade:auth-open', show);
      window.removeEventListener('cascade:auth-close', hide);
      window.removeEventListener('cascade:auth-mode', syncMode);
      window.removeEventListener('cascade:auth-invite', syncInvite);
    };
  }, []);

  const registering = mode === 'register';
  const submit = async event => {
    event.preventDefault();
    setError('');
    const result = await window.CASCADE_UI?.submitAuth?.({ name: name.trim(), email: email.trim(), password, rememberMe });
    if (!result?.ok) setError(result?.error || 'Authentication failed');
    else {
      setOpen(false);
      setPassword('');
      if (document.getElementById('authModal')) document.getElementById('authModal').style.display = 'none';
    }
  };
  const target = document.getElementById('react-auth-modal');
  if (!target) return null;
  return createPortal(<section className="modal auth-modal" role="dialog" aria-modal="true" aria-labelledby="authTitle" style={{ display: open ? undefined : 'none' }}>
    <h3 id="authTitle">{registering ? 'Create your CASCADE account' : 'Sign in to CASCADE'}</h3>
    <p>Use a workspace to organize and share projects with your team.</p>
    {inviteInfo && <p id="authInviteInfo" role="status">{inviteInfo}</p>}
    <div className="auth-tabs">
      <button className={`auth-tab${!registering ? ' active' : ''}`} id="authLoginTab" type="button" onClick={() => window.CASCADE_UI?.setAuthMode?.('login')}>Sign in</button>
      <button className={`auth-tab${registering ? ' active' : ''}`} id="authRegisterTab" type="button" onClick={() => window.CASCADE_UI?.setAuthMode?.('register')}>Create account</button>
    </div>
    <form onSubmit={submit}>
      {registering && <label className="auth-field" id="authNameField"><span>Name</span><input id="authName" autoComplete="name" placeholder="Your name" value={name} onChange={event => setName(event.target.value)} required /></label>}
      <label className="auth-field"><span>Email</span><input id="authEmail" type="email" autoComplete="email" placeholder="you@company.com" value={email} onChange={event => setEmail(event.target.value)} required /></label>
      <label className="auth-field"><span>Password</span><input id="authPassword" type="password" autoComplete={registering ? 'new-password' : 'current-password'} placeholder="At least 8 characters" value={password} onChange={event => setPassword(event.target.value)} minLength={8} required /></label>
      <label className="auth-field" id="rememberSessionField"><span><input id="rememberSession" type="checkbox" checked={rememberMe} onChange={event => setRememberMe(event.target.checked)} /> Keep me signed in on this device (30 days)</span></label>
      <div className="auth-error" id="authError" role="alert">{error}</div>
      <div className="modal-actions"><button className="btn primary" id="authSubmit" type="submit">{registering ? 'Create account' : 'Sign in'}</button></div>
    </form>
  </section>, target);
}

export function ChangePasswordModal() {
  const [values, setValues] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [error, setError] = useState('');
  const target = document.getElementById('react-change-password');
  useEffect(() => {
    const backdrop = document.getElementById('changePasswordModal');
    const open = () => { setValues({ currentPassword: '', newPassword: '', confirmPassword: '' }); setError(''); if (backdrop) backdrop.style.display = 'grid'; };
    const close = () => { setValues({ currentPassword: '', newPassword: '', confirmPassword: '' }); setError(''); if (backdrop) backdrop.style.display = 'none'; };
    window.addEventListener('cascade:password-open', open);
    window.addEventListener('cascade:password-close', close);
    return () => { window.removeEventListener('cascade:password-open', open); window.removeEventListener('cascade:password-close', close); };
  }, []);
  if (!target) return null;
  const update = key => event => setValues(previous => ({ ...previous, [key]: event.target.value }));
  const submit = async event => {
    event.preventDefault(); setError('');
    const result = await window.CASCADE_UI?.changePassword?.(values);
    if (!result?.ok) setError(result?.error || 'Could not update password');
    else window.dispatchEvent(new Event('cascade:password-close'));
  };
  return createPortal(<section className="modal auth-modal" role="dialog" aria-modal="true" aria-labelledby="changePasswordTitle">
    <h3 id="changePasswordTitle">Change password</h3>
    <form onSubmit={submit}>
      <label className="auth-field"><span>Current password</span><input id="currentPassword" type="password" autoComplete="current-password" value={values.currentPassword} onChange={update('currentPassword')} required /></label>
      <label className="auth-field"><span>New password</span><input id="newPassword" type="password" autoComplete="new-password" minLength={8} value={values.newPassword} onChange={update('newPassword')} required /></label>
      <label className="auth-field"><span>Confirm new password</span><input id="confirmPassword" type="password" autoComplete="new-password" minLength={8} value={values.confirmPassword} onChange={update('confirmPassword')} required /></label>
      <div className="auth-error" id="changePasswordError" role="alert">{error}</div>
      <div className="modal-actions"><button className="btn ghost" data-close="changePasswordModal" type="button" onClick={() => window.dispatchEvent(new Event('cascade:password-close'))}>Cancel</button><button className="btn primary" id="submitPasswordChange" type="submit">Update password</button></div>
    </form>
  </section>, target);
}

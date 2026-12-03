import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import { AuthModal, ChangePasswordModal } from './AuthModals.jsx';
import TreeView from './TreeView.jsx';
import './migration.css';

function ZoomControls() {
  const [scale, setScale] = useState(() => window.CASCADE_UI?.getScale?.() ?? 1);
  const [percentage, setPercentage] = useState(`${Math.round(scale * 100)}%`);
  const editing = useRef(false);

  useEffect(() => {
    const sync = event => {
      const next = event.detail?.scale ?? window.CASCADE_UI?.getScale?.() ?? 1;
      setScale(next);
      if (!editing.current) setPercentage(`${Math.round(next * 100)}%`);
    };
    window.addEventListener('cascade:zoom-change', sync);
    sync({ detail: { scale: window.CASCADE_UI?.getScale?.() ?? 1 } });
    return () => window.removeEventListener('cascade:zoom-change', sync);
  }, []);

  const nudge = amount => window.CASCADE_UI?.setScale((window.CASCADE_UI?.getScale?.() ?? scale) + amount);
  const commit = () => {
    editing.current = false;
    const match = String(percentage).trim().match(/^(\d{1,3}(?:\.\d+)?)%?$/);
    if (!match) {
      setPercentage(`${Math.round(scale * 100)}%`);
      return;
    }
    const value = Math.min(200, Math.max(1, Number(match[1])));
    window.CASCADE_UI?.setScale(value / 100);
    setPercentage(`${Math.round(value)}%`);
  };

  return <>
    <button id="canvasZoomOut" type="button" aria-label="Zoom out" title="Zoom out" onClick={() => nudge(-0.1)}>−</button>
    <input className="canvas-zoom-label" id="canvasZoomLabel" type="text" inputMode="decimal" aria-label="Zoom percentage" value={percentage} title="Enter a zoom percentage" onFocus={() => { editing.current = true; }} onChange={event => setPercentage(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }} />
    <button id="canvasZoomIn" type="button" aria-label="Zoom in" title="Zoom in" onClick={() => nudge(0.1)}>+</button>
    <button id="canvasFit" type="button" aria-label="Fit entire tree; very large trees may appear tiny, minimum zoom 1%" title="Fit entire tree; very large trees may appear tiny (minimum zoom 1%)" onClick={() => window.CASCADE_UI?.fit()}>Fit</button>
    <button id="canvasCenter" type="button" aria-label="Center tree" title="Center tree" onClick={() => window.CASCADE_UI?.center()}>◎</button>
  </>;
}

function LayoutSwitcher() {
  const [layout, setLayout] = useState(() => window.CASCADE_UI?.getLayout?.() ?? 'vertical');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const sync = event => setLayout(event.detail?.layout ?? window.CASCADE_UI?.getLayout?.() ?? 'vertical');
    window.addEventListener('cascade:layout-change', sync);
    sync({ detail: { layout: window.CASCADE_UI?.getLayout?.() ?? 'vertical' } });
    return () => window.removeEventListener('cascade:layout-change', sync);
  }, []);
  const horizontal = layout === 'horizontal';
  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    try { await window.CASCADE_UI?.toggleLayout?.(); }
    finally { setBusy(false); }
  };
  return <>
    <span>Layout</span>
    <button className="layout-switch" id="treeLayout" type="button" role="switch" aria-label="Tree layout" aria-checked={horizontal} data-layout={layout} disabled={busy} onClick={toggle}>
      <span className="layout-switch-track" aria-hidden="true"><span className="layout-switch-thumb" /></span>
      <span className="layout-switch-label">{horizontal ? 'Horizontal' : 'Vertical'}</span>
    </button>
  </>;
}

function App() {
  const layoutTarget = document.getElementById('react-layout-control');
  const zoomTarget = document.getElementById('react-canvas-tools');
  const authTarget = document.getElementById('react-auth-modal');
  const passwordTarget = document.getElementById('react-change-password');
  const treeTarget = document.getElementById('cascade');
  return <>
    {layoutTarget && createPortal(<LayoutSwitcher />, layoutTarget)}
    {zoomTarget && createPortal(<ZoomControls />, zoomTarget)}
    {authTarget && <AuthModal />}
    {passwordTarget && <ChangePasswordModal />}
    {treeTarget && createPortal(<TreeView />, treeTarget)}
  </>;
}

const root = document.getElementById('react-root');
if (root) createRoot(root).render(<App />);

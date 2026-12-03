import React, { useEffect, useReducer, useRef, useState } from 'react';

function NodeCard({ node }) {
  const wrapper = useRef(null);
  const [text, setText] = useState(node.text || '');
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(node.name || '');
  const [modified, setModified] = useState(() => window.CASCADE_UI.formatModified(node));
  const api = window.CASCADE_UI;
  const open = api.isNodeOpen(node);
  const readOnly = api.isReadOnly();
  const children = (node.children || []).filter(api.isNodeVisible);
  const badge = api.nodeBadge(node);

  useEffect(() => { if (wrapper.current) api.setupNodeDrag(wrapper.current, node); }, [node.id]);
  useEffect(() => { setText(node.text || ''); }, [node.id, node.text]);
  useEffect(() => { setName(node.name || ''); }, [node.id, node.name]);
  const saveName = commit => {
    if (commit && name.trim() !== (node.name || '')) { node.name = name.trim(); api.toast('Name updated'); }
    setRenaming(false);
    api.renderAll();
  };
  const changeText = event => {
    const value = event.target.value;
    node.text = value;
    const stamp = api.touchNode(node);
    setModified(stamp.label);
    setText(value);
    api.autosize(event.target);
    api.drawWires();
    api.scheduleSave();
  };
  const addChild = () => {
    const child = api.makeNode();
    node.children.push(child);
    node.open = true;
    api.renderAll();
    setTimeout(() => api.focusNode(child.id), 40);
  };
  const editLink = event => {
    event.stopPropagation();
    const value = prompt('Link URL (leave blank to remove):', node.url || '');
    if (value === null) return;
    const clean = value.trim();
    if (clean && !/^https?:\/\//i.test(clean)) return api.toast('The link must start with http:// or https://');
    node.url = clean;
    api.touchNode(node);
    api.renderAll();
  };

  return <div className="node" data-id={node.id} ref={wrapper} draggable={!readOnly}>
    <div className={`card${open ? '' : ' collapsed'}${node.hidden ? ' is-hidden' : ''}`} style={{ '--node-color': node.color || api.defaultNodeColor }}>
      <div className="card-head">
        <button className={`node-toggle${open ? ' open' : ''}${children.length ? '' : ' placeholder'}`} type="button" disabled={!children.length} title={open ? 'Collapse box' : 'Expand box'} aria-label={open ? 'Collapse box' : 'Expand box'} onClick={() => { node.open = !open; api.renderAll(); }}>▸</button>
        <button className={`badge-icon edit-trigger${badge.long ? ' badge-title' : ''}`} type="button" disabled={readOnly} title="Color and badge text — click to edit" style={badge.style} onClick={event => { event.stopPropagation(); api.openAppearance(event.currentTarget, node, 'box'); }}>{badge.text}</button>
        {renaming ? <input className="name-input" value={name} autoFocus onChange={event => setName(event.target.value)} onBlur={() => saveName(true)} onKeyDown={event => { event.stopPropagation(); if (event.key === 'Enter') { event.preventDefault(); saveName(true); } if (event.key === 'Escape') { event.preventDefault(); setName(node.name || ''); saveName(false); } }} /> : <span className={`card-name${node.name?.trim() ? '' : ' empty'}`} title={api.formatModified(node) || 'Double-click to rename'} onDoubleClick={event => { event.stopPropagation(); if (!readOnly) setRenaming(true); }}>{node.name?.trim() || 'box'}</span>}
        {!open && children.length > 0 && <span className="badge">+{api.countDescendants(node)} hidden</span>}
        <button className="card-eye" type="button" disabled={readOnly} title={node.hidden ? 'Unhide box' : 'Hide box'} aria-label={node.hidden ? 'Unhide box' : 'Hide box'} onClick={() => { node.hidden = !node.hidden; api.renderAll(); }} dangerouslySetInnerHTML={{ __html: node.hidden ? api.eyeOpen : api.eyeOff }} />
        <button className="card-del" type="button" disabled={readOnly} title="Remove box" aria-label="Remove box" onClick={() => { if (confirm('Remove this box and every box connected to it?')) { api.removeNode(node.id); api.renderAll(); } }}>×</button>
      </div>
      <textarea value={text} readOnly={readOnly} placeholder="Write here…" spellCheck={false} onChange={changeText} />
      <div className="card-meta">
        <time dateTime={node.modifiedAt || ''}>{modified}</time>
        {node.dueDate && <span className="due-date">{api.localizedDeadline(node.dueDate)}</span>}
        {node.url && /^https?:\/\//i.test(node.url) && <a className="card-link" href={node.url} target="_blank" rel="noopener noreferrer" title={node.url}>Abrir link ↗</a>}
        <button className="card-link-edit" type="button" disabled={readOnly} title={node.url ? 'Edit/remove link' : 'Add link'} aria-label={node.url ? 'Edit/remove link' : 'Add link'} onClick={editLink}>↗</button>
        <button className="card-link-edit" type="button" disabled={readOnly} title={node.dueDate ? `Deadline: ${node.dueDate} (click to edit)` : 'Set deadline'} aria-label="Set deadline" onClick={() => api.setDeadline(node)}>◷</button>
      </div>
      <div className="card-foot"><button className="add-child" type="button" disabled={readOnly} title="Add connected box below" aria-label="Add connected box below" onClick={addChild}>+</button></div>
    </div>
    {open && children.length > 0 && <div className="children">{children.map(child => <NodeCard key={child.id} node={child} />)}</div>}
  </div>;
}

export default function TreeView() {
  const [, refresh] = useReducer(value => value + 1, 0);
  useEffect(() => {
    const update = () => refresh();
    window.addEventListener('cascade:tree-change', update);
    return () => window.removeEventListener('cascade:tree-change', update);
  }, []);
  const api = window.CASCADE_UI;
  if (!api.hasActiveTitle()) return null;
  const nodes = api.getTreeNodes();
  if (!nodes.length) return <div className="starter"><p>This title has no boxes yet.</p><button className="btn primary" type="button" onClick={() => { api.getTreeNodes().push(api.makeNode()); api.renderAll(); }}>+ Create the first box</button></div>;
  return <>{nodes.filter(api.isNodeVisible).map(node => <NodeCard key={node.id} node={node} />)}</>;
}

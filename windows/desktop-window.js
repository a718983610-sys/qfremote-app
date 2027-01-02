'use strict';

// Only local window geometry in device-independent pixels. Never persist a page, title,
// device, URL or authorization, and never restore a session, fullscreen or minimization.
function validFrame(b) {
  return b && [b.x,b.y,b.width,b.height].every(n => Number.isInteger(n) && Math.abs(n) < 1000000) &&
    b.width > 0 && b.height > 0;
}
function placement(owner, saved, fit) {
  const middle = b => ({x:b.x + Math.floor(b.width / 2), y:b.y + Math.floor(b.height / 2)});
  const ref = validFrame(saved) && middle(saved);
  const previous = ref && fit(Math.max(saved.width,640), Math.max(saved.height,420), ref);
  const a = previous && previous.workArea;
  // getDisplayNearestPoint also returns a display for a disconnected monitor.
  // Only restore the old coordinates if their center is still on a real work area.
  const restore = a && ref.x >= a.x && ref.x < a.x + a.width && ref.y >= a.y && ref.y < a.y + a.height;
  const { width, height, workArea } = restore ? previous : fit(1280,800,middle(owner));
  const options = { width, height, minWidth:Math.min(width,640), minHeight:Math.min(height,420) };
  if (workArea) {
    const axis = (key,space,size) => workArea[key] + (restore
      ? Math.min(space - size, Math.max(0, saved[key] - workArea[key]))
      : Math.floor((space - size)/2));
    options.x = axis('x',workArea.width,width);
    options.y = axis('y',workArea.height,height);
  }
  return { options, maximized: !!restore && saved.maximized === true };
}

// Only a local host. No new WebContents, navigation, protocol, permissions or input injection.
// The app supplies the already-open page, local bar and normal session shutdown callbacks.
function createDesktopWindow({ BaseWindow, registry, isAllowed, endSession, dockSession, barHeight, savePlacement }) {
  let current = null;
  const active = () => current !== null;
  const owns = wc => !!current && (wc === current.page.webContents || wc === current.bar.webContents);
  const focused = () => !!current && !current.host.isDestroyed() && current.host.isFocused();
  function allowed(r) {
    return r === current && !r.host.isDestroyed() && !r.owner.isDestroyed() &&
      !r.page.webContents.isDestroyed() && !r.bar.webContents.isDestroyed() && isAllowed(r);
  }
  function move(r, from, to) {
    // Move in order; update the registry immediately after each move. Keep both invisible
    // until the frame and local exit controls have been installed successfully.
    for (const [key, view] of [['session', r.page], ['sessionBar', r.bar]]) {
      view.setVisible(false);
      from.contentView.removeChildView(view);
      to.contentView.addChildView(view);
      registry.register(key, view, { parent: to.contentView });
    }
  }
  function layout(r) {
    const { width, height } = r.host.getContentBounds();
    if (width < 1 || height < 1) return; // native minimize
    r.page.setBounds({ x: 0, y: barHeight, width, height: Math.max(0, height - barHeight) });
    r.bar.setBounds({ x: 0, y: 0, width, height: barHeight });
  }
  function state(r, detached) {
    r.bar.webContents.send('qf-sessionbar-state', {
      barId: r.context.barId, background: false, title: r.context.name || '远程桌面', mode: '远程桌面', detached, state: r.context.state || 'connecting',
      maximized: detached && r.host.isMaximized(), fullScreen: detached && r.host.isFullScreen()
    });
  }
  // Dock is the ONLY path which may keep a live page. If either move fails or the owner
  // disappears, dispose both WebContents (BaseWindow.destroy itself does not do this).
  function release(dock = false) {
    const r = current;
    if (!r) return false;
    const keep = dock && allowed(r);
    current = null; // ignore stale native events, including synchronous 'closed' from destroy()
    for (const remove of r.listeners) remove();
    // Save once per successful mount, never synchronously on every move/resize.
    // Read the normal frame before hiding; a failed settings write must not block disposal.
    if (r.mounted && savePlacement && !r.host.isDestroyed()) {
      try {
        const b = r.host.getNormalBounds();
        if (validFrame(b)) {
          const { x, y, width, height } = b;
          savePlacement({x, y, width, height, maximized: !r.host.isFullScreen() && r.host.isMaximized()});
        }
      } catch (_) { /* geometry is optional */ }
    }
    try { if (!r.host.isDestroyed()) r.host.hide(); } catch (_) { /* continue disposal */ }
    let returned = false;
    if (keep) {
      try {
        move(r, r.host, r.owner);
        state(r, false);
        returned = true;
      } catch (_) { /* mixed ownership is not recoverable; dispose below */ }
    }
    if (!returned) {
      registry.disposeOne('session');
      registry.disposeOne('sessionBar');
    }
    // A native close may already be on the stack. Do not call close() recursively.
    if (!r.host.isDestroyed()) {
      try { r.host.destroy(); } catch (_) { registry.disposeOne('desktopWindow'); }
    }
    registry.unregister('desktopWindow');
    return returned;
  }
  function mount({ owner, page, bar, context, options, maximized = false }) {
    if (current || !context || context.mode !== 'desktop' || !page || !bar ||
        owner.isDestroyed() || !owner.isVisible() || !owner.isFocused() ||
        page.webContents.isDestroyed() || bar.webContents.isDestroyed() ||
        !owner.contentView.children.includes(page) || !owner.contentView.children.includes(bar) ||
        !isAllowed({ owner, page, bar, context })) return false;
    let host;
    try {
      host = new BaseWindow({
        ...options, show: false, frame: false, skipTaskbar: false, resizable: true,
        minimizable: true, maximizable: true, fullscreenable: true, title: 'QFRemote · 远程桌面'
      });
    } catch (_) { return false; }
    const r = { owner, page, bar, context, host, listeners: [] };
    current = r;
    registry.register('desktopWindow', host, { kind: 'window' });
    const listen = (target, event, fn) => {
      const cb = (...args) => {
        if (r !== current) return;
        try { fn(...args); } catch (_) { if (r === current) endSession(); }
      };
      target.on(event, cb);
      r.listeners.push(() => target.removeListener(event, cb));
    };
    const refresh = () => {
      if (!allowed(r)) return endSession();
      layout(r);
      state(r, true);
    };
    try {
      move(r, owner, host);
      for (const event of ['resize', 'maximize', 'unmaximize', 'restore', 'enter-full-screen', 'leave-full-screen']) {
        listen(host, event, refresh);
      }
      listen(host, 'close', e => { e.preventDefault(); endSession(); });
      listen(host, 'closed', endSession);
      for (const view of [bar, page]) {
        listen(view.webContents, 'destroyed', endSession);
        listen(view.webContents, 'render-process-gone', endSession);
      }
      listen(bar.webContents, 'did-start-loading', endSession);
      listen(bar.webContents, 'before-input-event', (e, input) => key(bar.webContents, e, input));
      refresh();
      if (!allowed(r)) return false;
      bar.setVisible(true);
      page.setVisible(true);
      host.show();
      if (current === r && maximized) {
        try { host.maximize(); } catch (_) { /* keep the normal frame */ }
      }
      r.mounted = current === r;
      if (current === r && host.isFocused()) page.webContents.focus();
      return current === r;
    } catch (_) {
      if (r === current) endSession();
      return false;
    }
  }
  function focus() {
    const r = current;
    if (!r) return;
    if (!allowed(r)) return endSession();
    if (r.host.isMinimized()) r.host.restore();
    r.host.focus();
  }
  function command(sender, action) {
    const r = current;
    if (!r || r.bar.webContents !== sender) return;
    if (!allowed(r)) return endSession();
    if (!r.host.isFocused()) return;
    const w = r.host;
    if (action === 'dock') return dockSession();
    if (action === 'min') w.minimize();
    if (action === 'max' && !w.isFullScreen()) w.isMaximized() ? w.unmaximize() : w.maximize();
    if (action === 'fullscreen') {
      w.setFullScreen(!w.isFullScreen());
      if (focused()) r.page.webContents.focus();
    }
  }
  function key(sender, event, input) {
    if (!owns(sender)) return false;
    if (input.type === 'keyDown' &&
        (input.key === 'F11' || (input.key === 'Escape' && current.host.isFullScreen() &&
          !input.control && !input.meta && !input.alt && !input.shift))) {
      event.preventDefault();
      if (!input.isAutoRepeat) command(current.bar.webContents, 'fullscreen');
    } else if (input.type === 'keyDown' && (['F5', 'F9', 'F10'].includes(input.key) ||
      ((input.control || input.meta) && ['+', '=', '-', '0'].includes(input.key)))) {
      // The old shell reserved these keys. Never forward them or act on a different tab.
      event.preventDefault();
    }
    return true; // never run a shortcut against the other window
  }
  return { active, owns, focused, mount, release, focus, command, key, placement };
}

module.exports = { createDesktopWindow };

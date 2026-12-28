import 'dart:convert';

import 'constants.dart';
import 'jsbridge_guard.dart';

/// A user-requested, point-in-time measurement. Never interpret a canvas size
/// as the remote display mode, a frame acknowledgement or a DPI setting.
class SessionDisplaySnapshot {
  const SessionDisplaySnapshot._({
    required this.width,
    required this.height,
    required this.cssWidth,
    required this.cssHeight,
    required this.localInput,
    required this.pictureObserved,
  });

  final int width, height, cssWidth, cssHeight;
  final bool? localInput;
  final bool pictureObserved;

  static SessionDisplaySnapshot? parse(Object? raw) {
    try {
      Object? value = raw;
      for (var i = 0; i < 2 && value is String; i++) {
        if (value.length > 512) return null;
        value = jsonDecode(value);
      }
      if (value is! Map || value['v'] != 1 || value['v'] is! int) return null;
      final sizes = [value['w'], value['h'], value['cw'], value['ch']];
      if (sizes.any((n) => n is! int || n < 1 || n > 65535)) return null;
      final input = value['input'];
      return SessionDisplaySnapshot._(
        width: sizes[0] as int,
        height: sizes[1] as int,
        cssWidth: sizes[2] as int,
        cssHeight: sizes[3] as int,
        localInput: input is bool ? input : null,
        pictureObserved: value['drawn'] == true,
      );
    } on FormatException {
      return null;
    }
  }
}

/// Evaluate only in the current, foreground console session. Callers bind
/// [current] to the captured controller, route, session epoch and view state.
Future<SessionDisplaySnapshot?> readSessionDisplay({
  required String route,
  required bool Function() current,
  required Future<Object?> Function(String) evaluate,
}) async {
  if (!current() ||
      !isConsoleMainFrame(route) ||
      !isSessionStageAllowed(route) ||
      !Uri.parse(route).fragment.startsWith('session/')) {
    return null;
  }
  try {
    final result = await evaluate(
      '$kSessionDisplayProbe(${jsonEncode(kServerOrigin)})',
    ).timeout(const Duration(seconds: 3));
    return current() ? SessionDisplaySnapshot.parse(result) : null;
  } catch (_) {
    return null;
  }
}

/// Read-only, same-origin metrics from the currently bound desktop. No event
/// injection, pixel reads, frame listeners or account/device data returned.
/// The Web sentinel owns paint evidence; touching it here must not arm it.
const kSessionDisplayProbe = r'''(function (origin) {
  try {
    if (location.origin !== origin || location.pathname !== '/' || document.hidden ||
        typeof Sess === 'undefined' || !Sess.active || Sess.state !== 'connected' ||
        Sess.vm !== 11 || !Sess.nodeid || typeof bareNodeId !== 'function') return null;
    const route = location.hash;
    if (!route.startsWith('#session/') ||
        decodeURIComponent(route.slice(9)) !== (Sess.name || Sess.nodeid)) return null;
    const f = document.getElementById('qfFrame');
    if (!f || f !== Sess.frame || !f.isConnected || f.hidden || f.inert ||
        f.getAttribute('aria-hidden') === 'true' || !f.clientWidth || !f.clientHeight) return null;
    const w = f.contentWindow, doc = f.contentDocument;
    if (!w || !doc || w.location.origin !== origin ||
        w.location.pathname !== '/console-engine/' || doc.hidden) return null;
    const query = new URLSearchParams(w.location.search);
    if (query.getAll('node').length !== 1 || query.get('node') !== Sess.nodeid ||
        query.getAll('qfm').length !== 1 || query.get('qfm') !== 'frame') return null;
    const desk = doc.getElementById('Desk'), status = doc.getElementById('deskstatus');
    const d = w.desktop, m = d?.m, cn = w.currentNode;
    if (!desk || !status || !/^\s*(?:connected\b|已连接)/i.test(status.textContent) ||
        !cn || bareNodeId(cn._id || cn.id || cn.nodeid || '') !== Sess.nodeid ||
        bareNodeId(d?.nodeid || '') !== Sess.nodeid || d?.State !== 3 || m?.State !== 3 ||
        w.xxcurrentView !== 11 || !(desk instanceof w.HTMLCanvasElement) ||
        m.CanvasId !== desk || m.Canvas?.canvas !== desk || m.Canvas.isContextLost?.() ||
        !desk.width || !desk.height || !desk.clientWidth || !desk.clientHeight) return null;
    const box = desk.getBoundingClientRect();
    const group = doc.getElementById('DeskControlSpan'), toggle = doc.getElementById('DeskControl');
    let input = null;
    if (group && toggle && group.contains(toggle) && toggle.type === 'checkbox' &&
        typeof m.stopInput === 'boolean') {
      input = !w.xxdialogMode && !group.hidden && group.style.display !== 'none' &&
        !toggle.hidden && !toggle.matches(':disabled') && toggle.checked === true && !m.stopInput;
    }
    const p = typeof desktopPaint === 'undefined' ? null : desktopPaint;
    const drawn = !!p && p.drawn === true && p.desk === desk && p.status === status &&
      p.engine === d && p.renderer === m && p.sm === Sess.sm && p.gen === Sess.gen &&
      typeof QF_PRE !== 'undefined' && p.nav === QF_PRE.navGen &&
      m.protocol === 2 && Array.isArray(m.PendingOperations) &&
      typeof m.DoPendingOperations === 'function' && typeof p.release === 'function' &&
      typeof p.listener === 'function' && m.onPreDrawImage === p.listener;
    return JSON.stringify({v:1,w:desk.width,h:desk.height,
      cw:Math.round(box.width),ch:Math.round(box.height),input,drawn});
  } catch (_) { return null; }
})''';

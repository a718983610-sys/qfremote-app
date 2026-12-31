// Value mirror of server/ext/product-session/api-manual.cjs.
// Rebuilt 2026-12-31. Not the night-20261230 original.
// This file does not embed a key. Dart/Flutter were not run here.

class QfApiManual {
  static const warning = '密钥必须同说明书交付';
  static const version = '20261231-rebuild';
  static const commands = <String>[
    'ui.snapshot',
    'ui.tree',
    'ui.click',
    'ui.input',
    'app.open',
    'app.close',
    'file.read',
    'file.write',
    'script.run',
    'sys.info',
    'sys.ping',
    'sys.reset',
    'sys.handshake',
    'lea.pause',
    'lea.resume',
    'lea.revoke-all-keys',
    'lea.authorize-dangerous',
    'lea.revoke-dangerous-consent',
    'emergency_stop.recover',
  ];
  static const permission = <String, String>{
    'ui.snapshot': 'screen',
    'ui.tree': 'screen',
    'ui.click': 'input',
    'ui.input': 'input',
    'app.open': 'input',
    'app.close': 'input',
    'file.read': 'files',
    'file.write': 'files',
    'script.run': 'system',
    'sys.info': 'system',
    'sys.ping': 'system',
    'sys.reset': 'system',
    'sys.handshake': 'system',
    'lea.pause': 'system',
    'lea.resume': 'system',
    'lea.revoke-all-keys': 'system',
    'lea.authorize-dangerous': 'system',
    'lea.revoke-dangerous-consent': 'system',
    'emergency_stop.recover': 'system',
  };
  static const interfaces = <String>[
    'POST /api/lea/v1/keys',
    'GET /api/lea/v1/keys',
    'GET /api/lea/v1/keys/{key_id}/manual',
    'POST /api/lea/v1/keys/{key_id}/revoke',
    'GET /api/lea/v1/permissions',
    'POST /api/lea/v1/permissions',
  ];

  static String? fileName(String account, String deviceId) {
    String? clean(String value) {
      final text = value.trim();
      if (text.isEmpty || text.length > 80) return null;
      if (text.contains('..') ||
          text.contains('\\') ||
          text.contains('/') ||
          text.contains('\u0000') ||
          text.contains('\r') ||
          text.contains('\n')) {
        return null;
      }
      return text;
    }

    final a = clean(account);
    final d = clean(deviceId);
    if (a == null || d == null) return null;
    return 'QFRemote-API说明书-$a-$d.md';
  }
}

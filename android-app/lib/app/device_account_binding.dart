import '../data/db/app_database.dart';
import '../data/services/device_list_fetcher.dart';
import '../data/services/api_client.dart';
import '../ui/features/devices/device_list_view_model.dart';
import 'services.dart';

/// A live device VM belongs to exactly one server-confirmed identity.
/// Detachment is synchronous; reads completed later cannot revive that VM.
/// File selection uses the verified identity, never the saved or submitted login.
class DeviceAccountBinding {
  DeviceAccountBinding({
    required this.open,
    required this.source,
    required this.changed,
  });
  final Future<Services> Function(String owner) open;
  final DeviceListSource Function(Services services, String owner) source;
  final void Function() changed;
  Future<void> _tail = Future<void>.value();
  String? _owner;
  int epoch = 0;
  Services? _store;
  DeviceListViewModel? view;

  Future<void> _serial(Future<void> Function() op) {
    final next = _tail.then((_) => op());
    _tail = next.catchError((Object _) {});
    return next;
  }

  Future<void> detach({bool erase = false}) {
    ++epoch;
    final previous = _store;
    final previousView = view;
    _owner = null;
    _store = null;
    view = null;
    previousView?.dispose();
    if (previousView != null) changed();
    return _serial(() async {
      if (previous == null) return;
      try {
        if (erase) await previous.db.transaction(previous.db.clearAllData);
      } finally {
        await previous.dispose();
      }
    });
  }

  void updateBaseUrl(String origin) {
    final bound = _store;
    if (bound != null && bound.apiBaseUrl != origin) {
      bound.rebuildNetwork(baseUrl: origin);
    }
  }

  Future<void> bind(String verifiedOwner) async {
    if (verifiedOwner.trim().isEmpty) {
      await detach();
      return;
    }
    if (_owner == verifiedOwner) return;
    final cleanup = detach();
    _owner = verifiedOwner;
    final generation = epoch;
    await cleanup;
    if (generation != epoch) return;
    try {
      final services = await open(verifiedOwner);
      if (generation != epoch) {
        await services.dispose();
        return;
      }
      _store = services;
      view = DeviceListViewModel(
        services.deviceRepository,
        fetcher: source(services, verifiedOwner),
        runSerialized: _serial,
      );
      changed();
    } catch (_) {
      if (generation == epoch) {
        _owner = null;
        changed();
      }
      rethrow;
    }
  }

  static Future<Services> openForOwner(String owner, String baseUrl) async {
    final db = await QfDatabase.open(owner: owner);
    try {
      return await Services.build(
        db: db,
        apiClient: QfApiClient(baseUrl: baseUrl),
      );
    } catch (_) {
      await db.close();
      rethrow;
    }
  }
}

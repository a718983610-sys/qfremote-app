/// 会话页当前认的是哪一台设备。已连接只属于这一台自己的 video-ready。
class SessionSurface {
  const SessionSurface({
    this.nodeId,
    this.active = false,
    this.connecting = false,
    this.failed = false,
    this.reconnecting = false,
    this.preflightFor,
    this.cardShowing = false,
  });

  final String? nodeId;
  final bool active;
  final bool connecting;
  final bool failed;
  final bool reconnecting;
  final String? preflightFor;
  final bool cardShowing;

  static const empty = SessionSurface();

  bool get occupied =>
      active || connecting || failed || reconnecting || preflightFor != null;

  bool get showsConnected => active;
}

enum SessionRouteKind { stay, leave, preflight }

class SessionRouteStep {
  const SessionRouteStep(this.kind, this.surface, [this.preflightNodeId]);

  final SessionRouteKind kind;
  final SessionSurface surface;
  final String? preflightNodeId;
}

/// 路由换成另一台，或离开会话页时，上一台的已连接状态必须先撤掉。
SessionRouteStep stepSessionRoute(SessionSurface current, String? routeNodeId) {
  if (routeNodeId == null) {
    if (!current.occupied) {
      return SessionRouteStep(SessionRouteKind.stay, current);
    }
    return const SessionRouteStep(SessionRouteKind.leave, SessionSurface.empty);
  }
  if ((current.connecting || current.active) && current.nodeId == routeNodeId) {
    return SessionRouteStep(SessionRouteKind.stay, current);
  }
  if (current.failed && current.nodeId == routeNodeId && current.cardShowing) {
    return SessionRouteStep(SessionRouteKind.stay, current);
  }
  return SessionRouteStep(
    SessionRouteKind.preflight,
    SessionSurface(preflightFor: routeNodeId),
    routeNodeId,
  );
}

/// 预检按钮打向这次要进的设备。内存里留着的上一台不能抢这个目标。
String preflightTargetNode({
  required String requestedNodeId,
  String? rememberedNodeId,
  String? presenceNodeId,
}) {
  if (requestedNodeId.isNotEmpty) return requestedNodeId;
  if (presenceNodeId != null && presenceNodeId.isNotEmpty) {
    return presenceNodeId;
  }
  if (rememberedNodeId != null && rememberedNodeId.isNotEmpty) {
    return rememberedNodeId;
  }
  return '';
}

/// 退出账号后不保留上一台的设备号和已连接标志。
SessionSurface logoutSession(SessionSurface current) => SessionSurface.empty;

import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/session_surface.dart';

void main() {
  const connectedA = SessionSurface(nodeId: 'device-a', active: true);

  test('换到另一台时先撤掉上一台的已连接', () {
    final step = stepSessionRoute(connectedA, 'device-b');
    expect(step.kind, SessionRouteKind.preflight);
    expect(step.preflightNodeId, 'device-b');
    expect(step.surface.showsConnected, isFalse);
    expect(step.surface.nodeId, isNull);
    expect(step.surface.preflightFor, 'device-b');
  });

  test('预检重试打向这次的设备，不打向上一台', () {
    expect(
      preflightTargetNode(
        requestedNodeId: 'device-b',
        rememberedNodeId: 'device-a',
        presenceNodeId: 'device-b',
      ),
      'device-b',
    );
    expect(
      preflightTargetNode(
        requestedNodeId: 'device-b',
        rememberedNodeId: null,
        presenceNodeId: null,
      ),
      'device-b',
    );
  });

  test('同一台仍在连接或失败卡打开时不重复预检', () {
    expect(
      stepSessionRoute(
        const SessionSurface(nodeId: 'device-a', connecting: true),
        'device-a',
      ).kind,
      SessionRouteKind.stay,
    );
    expect(
      stepSessionRoute(
        const SessionSurface(
          nodeId: 'device-a',
          failed: true,
          cardShowing: true,
        ),
        'device-a',
      ).kind,
      SessionRouteKind.stay,
    );
  });

  test('离开会话路由和退出账号都清空设备号', () {
    final left = stepSessionRoute(connectedA, null);
    expect(left.kind, SessionRouteKind.leave);
    expect(left.surface.occupied, isFalse);
    final loggedOut = logoutSession(connectedA);
    expect(loggedOut.nodeId, isNull);
    expect(loggedOut.showsConnected, isFalse);
  });
}

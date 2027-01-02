import 'dart:async';

/// One monotonic deadline per user operation. Recompute before every step,
/// so headers, body and all optional lookups cannot each consume the full wait.
class RequestBudget {
  RequestBudget(this.timeout);
  final Duration timeout;
  final _elapsed = Stopwatch()..start();

  Duration get remaining {
    final left = timeout - _elapsed.elapsed;
    if (left <= Duration.zero) throw TimeoutException('请求超时', timeout);
    return left;
  }
}

class RequestSuperseded implements Exception {
  const RequestSuperseded();
}

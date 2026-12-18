import 'package:flutter/widgets.dart';

import 'qf_readonly_foreground.dart';

/// Attach only to an authorized product surface, not the legacy HomePage.
final class QfrReadOnlyLifecycle with WidgetsBindingObserver {
  QfrReadOnlyLifecycle(this._foreground, {WidgetsBinding? binding})
    : _binding = binding ?? WidgetsBinding.instance {
    _binding.addObserver(this);
    // A binding can start detached before its first Android view arrives.
    _foreground.setForeground(
      _binding.lifecycleState == AppLifecycleState.resumed,
    );
  }

  final QfrReadOnlyForeground _foreground;
  final WidgetsBinding _binding;

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.detached) {
      _foreground.detach();
    } else {
      _foreground.setForeground(state == AppLifecycleState.resumed);
    }
  }

  void dispose() {
    _binding.removeObserver(this);
    _foreground.detach();
  }
}

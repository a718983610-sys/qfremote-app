import 'package:flutter/widgets.dart';

import 'app/session/qf_native_android_bootstrap.dart';
import 'app/session/qf_native_product_contract.dart';
import 'ui/product_native_page.dart';
import 'ui/product_session_unavailable.dart';

/// Independent product entry. No legacy app import or runtime engine selector.
void main() => runQfrProduct();

/// Composition comes from build-time provisioned defines only
/// (QfrNativeComposition). Without them the entry stays unavailable;
/// nothing at runtime can substitute a binding.
void runQfrProduct({QfrNativeProductBinding? verifiedProductBinding}) {
  WidgetsFlutterBinding.ensureInitialized();
  final binding =
      verifiedProductBinding ?? QfrNativeComposition.fromEnvironment();
  runApp(
    binding != null && binding.configured
        ? QfrNativeProductPage(binding: binding)
        : const ProductSessionUnavailable(product: true),
  );
}

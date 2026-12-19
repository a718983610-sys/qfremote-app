import 'package:flutter/widgets.dart';

import 'app/session/qf_native_product_contract.dart';
import 'ui/product_native_page.dart';
import 'ui/product_session_unavailable.dart';

/// Independent product entry. No legacy app import or runtime engine selector.
void main() => runQfrProduct();

/// Only trusted native composition can supply the separately verified binding.
void runQfrProduct({QfrNativeProductBinding? verifiedProductBinding}) {
  WidgetsFlutterBinding.ensureInitialized();
  final binding = verifiedProductBinding;
  runApp(
    binding != null && binding.configured
        ? QfrNativeProductPage(binding: binding)
        : const ProductSessionUnavailable(product: true),
  );
}

/// Only the debug screenshot fixture may stay inside the WebView.
/// This does not add a production service or authorize cookie transfer.
bool isDebugFixtureNavigation(
  String? url, {
  required bool debugBuild,
  required String testUrl,
}) {
  if (!debugBuild || url == null || testUrl.isEmpty) return false;
  final fixture = Uri.tryParse(testUrl);
  final target = Uri.tryParse(url);
  if (fixture == null || target == null) return false;
  bool fixtureOrigin(Uri uri) =>
      uri.scheme == 'http' &&
      uri.host == '10.0.2.2' &&
      uri.port == 8791 &&
      uri.userInfo.isEmpty;
  return fixtureOrigin(fixture) && fixtureOrigin(target);
}

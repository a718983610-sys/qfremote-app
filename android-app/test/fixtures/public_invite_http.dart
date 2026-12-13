// In-memory only: no sockets, external URLs, cookies, or signed-in accounts.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

String inviteBody(String state, {bool? visible}) => jsonEncode({
  'ok': true,
  'state': state,
  'entranceVisible': visible ?? state == 'open',
  'endInclusive': '2030-01-01',
  'automaticExtension': false,
  'directAccessText': '来自响应的文案不得直接显示',
});

class InviteHeaders implements HttpHeaders {
  final fields = <String, String>{};
  @override
  ContentType? contentType = ContentType.json;
  @override
  void set(String name, Object value, {bool preserveHeaderCase = false}) {
    fields[name.toLowerCase()] = value.toString();
  }

  @override
  String? value(String name) => fields[name.toLowerCase()];
  @override
  dynamic noSuchMethod(Invocation i) =>
      throw UnsupportedError(i.memberName.toString());
}

class InviteResponse extends Stream<List<int>> implements HttpClientResponse {
  InviteResponse(
    String state, {
    String? raw,
    String? age,
    this.statusCode = 200,
    this.isRedirect = false,
    String mime = 'application/json',
    this.contentLength = -1,
    List<List<int>>? data,
  }) : chunks = data ?? [utf8.encode(raw ?? inviteBody(state))] {
    headers.contentType = ContentType.parse(mime);
    if (age != null) headers.set('age', age);
  }
  @override
  final int statusCode;
  @override
  final bool isRedirect;
  @override
  final int contentLength;
  @override
  final List<RedirectInfo> redirects = [];
  @override
  final InviteHeaders headers = InviteHeaders();
  final List<List<int>> chunks;
  @override
  StreamSubscription<List<int>> listen(
    void Function(List<int>)? onData, {
    Function? onError,
    void Function()? onDone,
    bool? cancelOnError,
  }) => Stream<List<int>>.fromIterable(chunks).listen(
    onData,
    onError: onError,
    onDone: onDone,
    cancelOnError: cancelOnError,
  );
  @override
  dynamic noSuchMethod(Invocation i) =>
      throw UnsupportedError(i.memberName.toString());
}

class InviteRequest implements HttpClientRequest {
  InviteRequest(this.uri, this.reply);
  final Future<InviteResponse> reply;
  @override
  final Uri uri;
  @override
  final InviteHeaders headers = InviteHeaders();
  @override
  bool followRedirects = true;
  @override
  int maxRedirects = 5;
  @override
  bool persistentConnection = true;
  bool sent = false;
  @override
  Future<HttpClientResponse> close() {
    sent = true;
    return reply;
  }

  @override
  dynamic noSuchMethod(Invocation i) =>
      throw UnsupportedError(i.memberName.toString());
}

class InviteHttp extends HttpOverrides {
  static const exact = 'https://app.qfremote.top/growth/api/activity';
  final responses = <Future<InviteResponse>>[];
  final requests = <InviteRequest>[];
  final other = <String>[];
  int opened = 0, closed = 0;
  Uri? wrongUri;
  void queue(String state) =>
      responses.add(Future.value(InviteResponse(state)));
  Completer<InviteResponse> delay() {
    final c = Completer<InviteResponse>();
    responses.add(c.future);
    return c;
  }

  @override
  HttpClient createHttpClient(SecurityContext? context) {
    opened++;
    return _Client(this);
  }
}

class _Client implements HttpClient {
  _Client(this.fixture);
  final InviteHttp fixture;
  @override
  Duration? connectionTimeout;
  @override
  Future<HttpClientRequest> getUrl(Uri uri) async {
    if (uri.toString() != InviteHttp.exact) {
      fixture.other.add(uri.path);
      throw StateError('not the fixed public route');
    }
    if (fixture.responses.isEmpty) {
      fixture.other.add('unexpected GET');
      throw StateError('no test response');
    }
    final req = InviteRequest(
      fixture.wrongUri ?? uri,
      fixture.responses.removeAt(0),
    );
    fixture.requests.add(req);
    return req;
  }

  @override
  void close({bool force = false}) {
    if (!force) fixture.other.add('no force-close');
    fixture.closed++;
  }

  @override
  dynamic noSuchMethod(Invocation i) {
    fixture.other.add(i.memberName.toString());
    throw UnsupportedError('unexpected HTTP method');
  }
}

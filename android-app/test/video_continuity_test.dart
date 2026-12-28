import 'dart:async';
import 'dart:typed_data';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/app/session/qf_native_product_contract.dart';
import 'package:qfremote/core/session_perf.dart';

Uint8List packet(int seq) {
  final bytes = ByteData(24)
    ..setUint32(0, 0x51465631)
    ..setUint64(4, seq)
    ..setUint32(12, 1)
    ..setUint32(16, 1)
    ..setUint32(20, seq);
  return bytes.buffer.asUint8List();
}

void main() {
  test('slow decoder keeps only the newest validated complete frame', () async {
    final input = StreamController<List<int>>();
    final first = Completer<void>();
    final unblock = Completer<void>();
    final decoded = <int>[];
    final output = QfrNativeFrames.forDisplay(input.stream).asyncMap((
      frame,
    ) async {
      decoded.add(frame.pixels.last);
      if (!first.isCompleted) {
        first.complete();
        await unblock.future;
      }
      return frame.pixels.last;
    }).toList();
    input.add(packet(1));
    await first.future;
    for (var i = 2; i <= 60; i++) {
      input.add(packet(i).sublist(0, 21));
      input.add(packet(i).sublist(21));
    }
    await input.close();
    await Future<void>.delayed(Duration.zero);
    expect(decoded, [1]);
    unblock.complete();
    expect(await output, [1, 60]);
  });

  test('coalesced frames do not hide malformed data while paused', () async {
    final input = StreamController<List<int>>();
    final first = Completer<void>();
    final unblock = Completer<void>();
    final result = QfrNativeFrames.forDisplay(input.stream).asyncMap((
      frame,
    ) async {
      first.complete();
      await unblock.future;
      return frame.pixels.last;
    });
    final check = expectLater(
      result,
      emitsInOrder([1, emitsError(isFormatException)]),
    );
    input.add(packet(1));
    await first.future;
    input.add([...packet(2), ...packet(2)]);
    await input.close();
    await Future<void>.delayed(Duration.zero);
    unblock.complete();
    await check;
  });

  test(
    'a fast consumer keeps every full frame, including the last one',
    () async {
      final packets = [for (var n = 1; n <= 15; n++) ...packet(n)];
      final frames = await QfrNativeFrames.forDisplay(
        Stream.value(packets),
      ).toList();
      expect(frames.map((f) => f.pixels.last), [
        for (var n = 1; n <= 15; n++) n,
      ]);
    },
  );

  test(
    'old WebView probe cannot overwrite or unlock the new request',
    () async {
      final probe = SessionStageProbe();
      var count = 0;
      final a = Completer<String>();
      final b = Completer<String>();
      Future<String> evaluate(String _) => ++count == 1 ? a.future : b.future;
      final first = probe.read(evaluate: evaluate, current: () => true);
      expect(await probe.read(evaluate: evaluate, current: () => true), isNull);
      probe.reset();
      final next = probe.read(evaluate: evaluate, current: () => true);
      a.complete('{"sessState":"connected"}');
      expect(await first, isNull);
      expect(await probe.read(evaluate: evaluate, current: () => true), isNull);
      b.complete('{"sessState":"connecting"}');
      expect((await next)?.sessState, 'connecting');
      expect(count, 2);
    },
  );
}

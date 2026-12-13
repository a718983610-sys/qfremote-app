/// Compatibility entry point; all output is owned by the one Node generator.
import 'dart:io';

Future<void> main(List<String> args) async {
  final process = await Process.start(
    'node',
    ['design-tokens/generate.mjs', ...args],
    mode: ProcessStartMode.inheritStdio,
  );
  exitCode = await process.exitCode;
}

package qfremote.build;

import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

/**
 * Flutter passes each dart-define as a base64-encoded key=value. A build
 * without the paired product implementation must not emit a distributable
 * or unsigned package claiming to use QFCore. Do not inspect signing inputs.
 */
public final class SessionEnginePolicy {
    private SessionEnginePolicy() {}

    public static boolean permitsPackaging(String defines) {
        return false; // Only explicit unsigned product candidates until release integration.
    }

    /** Formal app identity, but only for an explicitly isolated unsigned artifact. */
    public static boolean permitsIdentityCandidate(String defines, boolean explicit,
                                                   boolean signingConfigured, boolean labDebug,
                                                   String variant) {
        return explicit && !signingConfigured && !labDebug && "unsigned".equals(variant)
                && matchesEngine(defines, "qfr.product-session.v1");
    }

    private static boolean matchesEngine(String defines, String engine) {
        if (defines == null || defines.isEmpty()) return false;
        boolean seen = false;
        for (String encoded : defines.split(",", -1)) {
            final String pair;
            try {
                byte[] data = Base64.getDecoder().decode(encoded);
                pair = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(data)).toString();
            } catch (IllegalArgumentException | CharacterCodingException invalid) {
                return false;
            }
            final int separator = pair.indexOf('=');
            if (separator < 1 || pair.indexOf(0) >= 0) return false;
            if (!pair.substring(0, separator).equals("QFR_SESSION_ENGINE")) continue;
            if (seen || !pair.substring(separator + 1).equals(engine)) return false;
            seen = true;
        }
        return seen;
    }
}

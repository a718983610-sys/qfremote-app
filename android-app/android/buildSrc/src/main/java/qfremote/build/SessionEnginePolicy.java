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
        return matchesEngine(defines, "qfr.legacy.mesh.v1");
    }

    /** Formal app identity, but only for an explicitly isolated unsigned artifact. */
    public static boolean permitsIdentityCandidate(String defines, boolean explicit,
                                                   boolean signingConfigured, boolean labDebug,
                                                   String variant) {
        return explicit && !signingConfigured && !labDebug && "unsigned".equals(variant)
                && matchesEngine(defines, "qfr.product-session.v1");
    }

    /**
     * Stage A isolated signed candidate (parent-approved 2026-12-31):
     * formal certificate + native product-session engine, release variant
     * only, explicit flag, complete signing, never lab. Artifact only;
     * stage B (distribution / same-version lock) is NOT approved.
     * Mirror of permitsIdentityCandidate with signing required instead of
     * forbidden. Default off: without the flag nothing changes.
     */
    public static boolean permitsSignedCandidate(String defines, boolean explicit,
                                                 boolean signingComplete, boolean labDebug,
                                                 String variant) {
        return explicit && signingComplete && !labDebug && "release".equals(variant)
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

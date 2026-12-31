import java.nio.charset.StandardCharsets;
import java.util.Base64;
import qfremote.build.SessionEnginePolicy;

public final class SessionEnginePolicyCheck {
    private static int checked;
    private static String encode(String s) {
        return Base64.getEncoder().encodeToString(s.getBytes(StandardCharsets.UTF_8));
    }
    private static void verify(boolean expected, String value) {
        if (SessionEnginePolicy.permitsPackaging(value) != expected)
            throw new AssertionError("Session policy case " + (checked + 1));
        ++checked;
    }
    private static void candidate(boolean expected, boolean explicit, boolean signing, boolean lab, String variant, String input) {
        if (SessionEnginePolicy.permitsIdentityCandidate(input, explicit, signing, lab, variant) != expected)
            throw new AssertionError("Candidate policy case " + (checked + 1));
        ++checked;
    }
    private static void signed(boolean expected, boolean explicit, boolean signing, boolean lab, String variant, String input) {
        if (SessionEnginePolicy.permitsSignedCandidate(input, explicit, signing, lab, variant) != expected)
            throw new AssertionError("Signed candidate policy case " + (checked + 1));
        ++checked;
    }
    public static void main(String[] args) {
        String prefix = "QFR_SESSION_ENGINE=";
        String legacy = encode(prefix + "qfr.legacy.mesh.v1");
        String core = encode(prefix + "qfr.product-session.v1");
        String other = encode("FLUTTER_VERSION=3.47.8");
        verify(true, legacy);
        verify(true, other + "," + legacy);
        verify(true, legacy + "," + encode("JSON=a=b"));
        verify(false, null);
        verify(false, "");
        verify(false, other);
        verify(false, core);
        verify(false, encode(prefix));
        verify(false, encode(prefix + "qfr.legacy.mesh.v1 "));
        verify(false, encode(prefix + "QFR.LEGACY.MESH.V1"));
        verify(false, encode("OTHER=" + prefix + "qfr.legacy.mesh.v1"));
        verify(false, legacy + "," + core);
        verify(false, core + "," + legacy);
        verify(false, legacy + "," + legacy);
        verify(false, legacy + ",");
        verify(false, "!!," + legacy);
        verify(false, encode("QFR_SESSION_ENGINE") + "," + legacy);
        verify(false, encode(prefix + "qfr.legacy.mesh.v1" + (char) 0));
        verify(false, "////," + legacy);
        candidate(true, true, false, false, "unsigned", core);
        candidate(true, true, false, false, "unsigned", other + "," + core);
        candidate(false, false, false, false, "unsigned", core);
        candidate(false, true, true, false, "unsigned", core);
        candidate(false, true, false, true, "unsigned", core);
        candidate(false, true, false, false, "release", core);
        candidate(false, true, false, false, "debug", core);
        candidate(false, true, false, false, null, core);
        candidate(false, true, false, false, "unsigned", legacy);
        candidate(false, true, false, false, "unsigned", core + "," + core);
        candidate(false, true, false, false, "unsigned", legacy + "," + core);
        candidate(false, true, false, false, "unsigned", null);
        candidate(false, true, false, false, "unsigned", "!!," + core);
        signed(true, true, true, false, "release", core);
        signed(true, true, true, false, "release", other + "," + core);
        signed(false, false, true, false, "release", core);
        signed(false, true, false, false, "release", core);
        signed(false, true, true, true, "release", core);
        signed(false, true, true, false, "unsigned", core);
        signed(false, true, true, false, "debug", core);
        signed(false, true, true, false, "profile", core);
        signed(false, true, true, false, null, core);
        signed(false, true, true, false, "release", legacy);
        signed(false, true, true, false, "release", null);
        signed(false, true, true, false, "release", "");
        signed(false, true, true, false, "release", other);
        signed(false, true, true, false, "release", core + "," + core);
        signed(false, true, true, false, "release", legacy + "," + core);
        signed(false, true, true, false, "release", "!!," + core);
        System.out.println("session-engine-policy: " + checked + " checks passed");
    }
}

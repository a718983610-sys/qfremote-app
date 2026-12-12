package qfremote.build;

/** Closed list: only unflavored, canonical variants have a packaging policy. */
public final class AppArtifactPolicy {
    private AppArtifactPolicy() {}

    public static boolean enabled(String name, String type, boolean flavored,
                                  boolean debuggable, String signing, boolean complete) {
        if (flavored || type == null || !type.equals(name)) return false;
        switch (type) {
            case "debug":
                return debuggable && "debug".equals(signing);
            case "unsigned":
                return !debuggable && signing == null;
            case "release":
                return complete && !debuggable && "release".equals(signing);
            default:
                // Includes Flutter's debug-derived profile. Re-enable a new type
                // only after its signing and publication contracts are specified.
                return false;
        }
    }

    public static boolean aggregate(String name) {
        return "assemble".equals(name) || "bundle".equals(name) ||
               "build".equals(name) || "publish".equals(name);
    }
}

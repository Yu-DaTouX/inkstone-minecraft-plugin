package dev.inkstone.companion.core;

import com.google.gson.Gson;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.Map;
import java.util.UUID;
import net.fabricmc.loader.api.FabricLoader;

final class LauncherObserver {
	static void start(GameBridge bridge) throws Exception {
		Path directory = Path.of(System.getProperty("user.home"), ".inkstone", "minecraft-observers");
		start(bridge, directory, FabricLoader.getInstance().getGameDir());
	}

	static CompanionServer start(GameBridge bridge, Path directory, Path gameDir) throws Exception {
		Files.createDirectories(directory);
		String id = ProcessHandle.current().pid() + "-" + UUID.randomUUID();
		Path record = directory.resolve(id + ".json");
		byte[] secret = new byte[32];
		new SecureRandom().nextBytes(secret);
		String token = HexFormat.of().formatHex(secret);
		CompanionServer server = new CompanionServer(0, token, (path, body) -> {
			try {
				return switch (path) {
					case "/observe/status" -> CompanionServer.Response.ok(bridge.status());
					case "/observe/player" -> CompanionServer.Response.ok(bridge.player());
					case "/observe/perf" -> CompanionServer.Response.ok(bridge.perf());
					case "/observe/screen" -> CompanionServer.Response.image(bridge.frame(false).png());
					default -> CompanionServer.Response.error(403, "launcher observation is read only");
				};
			} catch (Exception e) {
				return CompanionServer.Response.error(409, "observation unavailable; check whether a world is open");
			}
		});
		server.start();
		try {
			if (Files.getFileStore(directory).supportsFileAttributeView("posix")) Files.createFile(record, PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
			else Files.createFile(record);
			record.toFile().deleteOnExit();
			Files.writeString(record, new Gson().toJson(Map.of("port", server.port(), "token", token, "gameDir", gameDir.toAbsolutePath().normalize().toString())));
		} catch (Exception e) {
			server.stop();
			throw e;
		}
		return server;
	}
}

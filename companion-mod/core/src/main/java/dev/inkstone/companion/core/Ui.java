package dev.inkstone.companion.core;

import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Set;
import java.util.function.Function;

public final class Ui {
	private Ui() {
	}

	public static <T> List<T> reachable(List<? extends T> roots, int depth, Function<T, ? extends List<? extends T>> children) {
		List<T> found = new ArrayList<>();
		collect(roots, depth, children, found, Collections.newSetFromMap(new IdentityHashMap<>()));
		return found;
	}

	private static <T> void collect(List<? extends T> nodes, int depth, Function<T, ? extends List<? extends T>> children, List<T> found, Set<T> seen) {
		for (T node : nodes) {
			if (!seen.add(node)) continue;
			found.add(node);
			if (depth <= 0) continue;
			List<? extends T> next = children.apply(node);
			if (next == null || next.isEmpty()) continue;
			collect(next, depth - 1, children, found, seen);
		}
	}

	public static String kind(String className, boolean hasMenu) {
		String name = className == null ? "" : className;
		if (name.contains("Chat")) return "chat";
		if (name.contains("Sign")) return "sign";
		if (name.contains("Book") || name.contains("Lectern")) return "book";
		if (name.contains("Anvil")) return "anvil";
		if (name.contains("Creative")) return "creative";
		if (hasMenu) return "container";
		return "other";
	}

	public static int button(String name) {
		return switch (name == null ? "left" : name.toLowerCase()) {
			case "right" -> 1;
			case "middle" -> 2;
			default -> 0;
		};
	}
}

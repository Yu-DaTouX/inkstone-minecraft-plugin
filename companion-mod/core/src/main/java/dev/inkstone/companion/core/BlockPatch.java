package dev.inkstone.companion.core;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.regex.Pattern;

public final class BlockPatch<S> {
	private static final int MAX_CELLS = 1024;
	private static final Pattern BUILDING = Pattern.compile("minecraft:(?:air|cave_air|void_air|stone|cobblestone|deepslate|andesite|diorite|granite|calcite|tuff|polished_[a-z_]+|bricks|[a-z_]*(?:_brick|_tile)s|[a-z_]*sandstone|quartz_block|quartz_pillar|smooth_quartz|glass|[a-z_]+_(?:stairs|slab|planks|log|wood|terracotta|concrete|wool|stained_glass)|terracotta|[a-z_]+copper|copper_block|cut_copper|sea_lantern|glowstone|ochre_froglight|pearlescent_froglight|verdant_froglight)");

	public interface World<S> {
		Object scope();
		String dimension();
		S parse(String state) throws Exception;
		S read(Pos pos);
		String format(S state);
		boolean staticBlock(Pos pos, S state);
		boolean write(Pos pos, S state);
	}

	public record Pos(int x, int y, int z) {}
	private record Change<S>(Pos pos, S before, S after) {}
	private record Entry<S>(WeakReference<Object> scope, List<Change<S>> changes, boolean applied) {}
	private final Map<String, Entry<S>> entries = new LinkedHashMap<>();

	public Map<String, Object> run(JsonObject body, World<S> world, Control control) throws Exception {
		String action = Json.string(body, "action", "");
		if (action.equals("preview")) return preview(body, world);
		if (!action.equals("apply") && !action.equals("undo")) throw new IllegalArgumentException("action must be preview, apply or undo");
		synchronized (control) {
			if (!control.agent()) return Json.map("ok", false, "error", "user_control");
			return commit(action, Json.string(body, "patch_id", ""), world);
		}
	}

	private Map<String, Object> preview(JsonObject body, World<S> world) throws Exception {
		JsonArray origin = array(body.get("origin"), "origin");
		if (origin.size() != 3) throw new IllegalArgumentException("origin needs three integer coordinates");
		int x = coordinate(origin.get(0)), y = coordinate(origin.get(1)), z = coordinate(origin.get(2));
		if (!(body.get("palette") instanceof JsonObject rawPalette)) throw new IllegalArgumentException("palette must be an object");
		Map<Character, S> palette = new LinkedHashMap<>();
		if (rawPalette.size() > 62) throw new IllegalArgumentException("palette supports at most 62 symbols");
		for (var entry : rawPalette.entrySet()) {
			String key = entry.getKey();
			if (!key.matches("[A-Za-z0-9]")) throw new IllegalArgumentException("palette keys must be single letters or digits; . keeps the old block");
			String state = string(entry.getValue());
			if (state.length() > 192 || !state.matches("[a-z0-9_:./]+(?:\\[[a-z0-9_=,]+\\])?")) throw new IllegalArgumentException("invalid block state syntax for " + key);
			palette.put(key.charAt(0), world.parse(state));
		}
		JsonArray layers = array(body.get("layers"), "layers");
		int height = layers.size(), depth = array(layers.get(0), "layer").size();
		int width = string(array(layers.get(0), "layer").get(0)).length();
		if (width < 1 || width > 32 || depth > 32 || height > 32 || width * depth * height > MAX_CELLS) throw new IllegalArgumentException("patch limit: 32 blocks per axis, at most " + MAX_CELLS + " cells");
		List<Change<S>> changes = new ArrayList<>();
		List<List<String>> before = new ArrayList<>(), after = new ArrayList<>();
		Map<String, Integer> legend = new LinkedHashMap<>();
		for (int dy = 0; dy < height; dy++) {
			JsonArray layer = array(layers.get(dy), "layer");
			if (layer.size() != depth) throw new IllegalArgumentException("layers must have equal depth");
			List<String> a = new ArrayList<>(), b = new ArrayList<>();
			for (int dz = 0; dz < depth; dz++) {
				String row = string(layer.get(dz));
				if (row.length() != width) throw new IllegalArgumentException("rows must have equal width");
				List<String> oldRow = new ArrayList<>(), newRow = new ArrayList<>();
				for (int dx = 0; dx < width; dx++) {
					char symbol = row.charAt(dx);
					if (symbol != '.' && !palette.containsKey(symbol)) throw new IllegalArgumentException("unknown palette symbol " + symbol);
					Pos pos = new Pos(x + dx, y + dy, z + dz);
					S old = world.read(pos), next = symbol == '.' ? old : palette.get(symbol);
					if (!Objects.equals(old, next)) {
						if (!editable(world, pos, old) || !editable(world, pos, next)) throw new IllegalArgumentException("only static vanilla building blocks without fluids or block entities are editable at " + pos);
						changes.add(new Change<>(pos, old, next));
					}
					oldRow.add(code(legend, world.format(old)));
					newRow.add(code(legend, world.format(next)));
				}
				a.add(String.join(" ", oldRow));
				b.add(String.join(" ", newRow));
			}
			before.add(a);
			after.add(b);
		}
		String id = changes.isEmpty() ? null : UUID.randomUUID().toString();
		if (id != null) {
			entries.values().removeIf(entry -> entry.scope().get() == null);
			while (entries.size() >= 32) entries.remove(entries.keySet().iterator().next());
			entries.put(id, new Entry<>(new WeakReference<>(world.scope()), List.copyOf(changes), false));
		}
		return Json.map("ok", true, "dimension", world.dimension(), "origin", List.of(x,y,z), "size", List.of(width,height,depth), "changed", changes.size(), "patch_id", id, "legend", List.copyOf(legend.keySet()), "before", before, "after", after);
	}

	private Map<String, Object> commit(String action, String id, World<S> world) {
		boolean undo = action.equals("undo");
		Entry<S> entry = entries.get(id);
		if (entry == null || entry.scope().get() != world.scope() || entry.applied() != undo) throw new IllegalArgumentException("patch id is invalid, expired, in another world/dimension, or already used for this action");
		for (Change<S> c : entry.changes()) {
			S state = world.read(c.pos());
			if (!Objects.equals(state, undo ? c.after() : c.before()) || !editable(world, c.pos(), state)) throw new IllegalArgumentException("patch conflict at " + c.pos() + "; nothing changed, preview again");
		}
		List<Change<S>> attempted = new ArrayList<>();
		try {
			for (Change<S> c : entry.changes()) {
				attempted.add(c);
				S target = undo ? c.before() : c.after();
				if (!world.write(c.pos(), target) || !Objects.equals(world.read(c.pos()), target)) throw new IllegalStateException("block rejected at " + c.pos());
			}
		} catch (RuntimeException error) {
			List<Pos> failed = new ArrayList<>();
			for (Change<S> c : attempted.reversed()) {
				try {
					S state = undo ? c.after() : c.before();
					if (!Objects.equals(world.read(c.pos()), state)) world.write(c.pos(), state);
					if (!Objects.equals(world.read(c.pos()), state)) failed.add(c.pos());
				} catch (RuntimeException ignored) { failed.add(c.pos()); }
			}
			if (!failed.isEmpty()) throw new IllegalStateException("patch failed and could not restore positions: " + failed, error);
			throw new IllegalArgumentException("patch failed and was rolled back: " + error.getMessage(), error);
		}
		if (undo) entries.remove(id);
		else entries.put(id, new Entry<>(entry.scope(), entry.changes(), true));
		return Json.map("ok", true, "action", action, "patch_id", id, "dimension", world.dimension(), "changed", entry.changes().size());
	}

	private boolean editable(World<S> world, Pos pos, S state) {
		return BUILDING.matcher(world.format(state).split("\\[", 2)[0]).matches() && world.staticBlock(pos, state);
	}

	private static String code(Map<String, Integer> legend, String state) {
		return Integer.toString(legend.computeIfAbsent(state, key -> legend.size()), 36);
	}

	private static int coordinate(JsonElement value) {
		if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) throw new IllegalArgumentException("coordinates must be integers");
		double n = value.getAsDouble();
		if (n != Math.rint(n) || Math.abs(n) > 30_000_000) throw new IllegalArgumentException("coordinates out of range");
		return (int)n;
	}

	private static JsonArray array(JsonElement value, String label) {
		if (!(value instanceof JsonArray a) || a.isEmpty()) throw new IllegalArgumentException(label + " needs a nonempty array");
		return a;
	}

	private static String string(JsonElement value) {
		if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString()) throw new IllegalArgumentException("expected string");
		return value.getAsString();
	}
}

package app.hapi.protocol.catalog

import app.hapi.protocol.wire.ClaudeModelSummary

/**
 * Static model / effort catalogs — data port of `shared/src/models.ts`
 * (`CLAUDE_MODEL_LABELS`) and `shared/src/effort.ts` (`CLAUDE_EFFORT_LABELS`),
 * plus the composer option-list builders from
 * `web/src/components/AssistantChat/claudeModelOptions.ts` /
 * `claudeEffortOptions.ts`. Codex-family model lists are NOT static — they
 * come from `GET /api/sessions/:id/codex-models` per session.
 */
object ClaudeModels {
    /** `CLAUDE_MODEL_LABELS` — declaration order preserved (picker order). */
    val LABELS: Map<String, String> = linkedMapOf(
        "opus" to "Opus",
        "fable" to "Fable",
        "sonnet" to "Sonnet",
        "haiku" to "Haiku",
    )

    /** `CLAUDE_MODEL_PRESETS`. */
    val PRESETS: List<String> = LABELS.keys.toList()

    /** `getClaudeModelLabel`: trimmed lookup; unknown/blank → null. */
    fun label(model: String?): String? {
        val trimmed = model?.trim().orEmpty()
        if (trimmed.isEmpty()) return null
        return LABELS[trimmed]
    }
}

object ClaudeEfforts {
    /** `CLAUDE_EFFORT_LABELS` — ascending order preserved. */
    val LABELS: Map<String, String> = linkedMapOf(
        "low" to "Low",
        "medium" to "Medium",
        "high" to "High",
        "xhigh" to "XHigh",
        "max" to "Max",
    )

    /** `CLAUDE_EFFORT_LEVELS`. */
    val LEVELS: List<String> = LABELS.keys.toList()
}

/**
 * One picker row: `value == null` means "clear back to the agent default"
 * (wire `model: null` / `effort: null`).
 */
data class CatalogOption(
    val value: String?,
    val label: String,
    /** Section the row sits under ([ModelCatalog.OTHER_MODELS_GROUP]); null = top section. */
    val group: String? = null,
)

object ModelCatalog {
    /** Group of earlier model versions; the UI titles it "Other models". */
    const val OTHER_MODELS_GROUP = "other-models"

    /**
     * `normalizeClaudeComposerModel`: `auto`/`default`/blank collapse to null
     * (the Default row).
     */
    fun normalizeClaudeModel(model: String?): String? {
        val trimmed = model?.trim()
        if (trimmed.isNullOrEmpty() || trimmed == "auto" || trimmed == "default") return null
        return trimmed
    }

    /**
     * `getClaudeComposerModelOptions`: Default first, then a synthetic row for
     * a current model outside the preset list, then the presets.
     */
    fun claudeModelOptions(currentModel: String?): List<CatalogOption> {
        val normalized = normalizeClaudeModel(currentModel)
        val options = mutableListOf(CatalogOption(value = null, label = "Default"))
        if (normalized != null && normalized !in ClaudeModels.PRESETS) {
            options += CatalogOption(normalized, ClaudeModels.label(normalized) ?: normalized)
        }
        ClaudeModels.PRESETS.forEach { preset ->
            options += CatalogOption(preset, ClaudeModels.label(preset) ?: preset)
        }
        return options
    }

    /** `normalizeClaudeComposerEffort`: lowercased; `auto`/`default`/blank → null. */
    fun normalizeClaudeEffort(effort: String?): String? {
        val trimmed = effort?.trim()?.lowercase()
        if (trimmed.isNullOrEmpty() || trimmed == "auto" || trimmed == "default") return null
        return trimmed
    }

    /** "Default", or "Default (Medium)" when the model's default effort is known. */
    fun defaultEffortLabel(defaultEffort: String?): String =
        if (defaultEffort.isNullOrBlank()) "Default" else "Default (${effortLabel(defaultEffort)})"

    private fun effortLabel(effort: String): String =
        ClaudeEfforts.LABELS[effort] ?: effort.replaceFirstChar { it.uppercaseChar() }

    /**
     * `getClaudeComposerEffortOptions`: Default first (naming the model's
     * default effort when known), synthetic current, then the levels the
     * model accepts (`supportedLevels` null = every level).
     */
    fun claudeEffortOptions(
        currentEffort: String?,
        supportedLevels: List<String>? = null,
        defaultEffort: String? = null,
    ): List<CatalogOption> {
        val normalized = normalizeClaudeEffort(currentEffort)
        val levels = supportedLevels?.let { supported -> ClaudeEfforts.LEVELS.filter { it in supported } }
            ?: ClaudeEfforts.LEVELS
        val options = mutableListOf(CatalogOption(value = null, label = defaultEffortLabel(defaultEffort)))
        if (normalized != null && normalized !in levels) {
            options += CatalogOption(
                normalized,
                ClaudeEfforts.LABELS[normalized]
                    ?: normalized.replaceFirstChar { it.uppercaseChar() },
            )
        }
        levels.forEach { level ->
            options += CatalogOption(level, ClaudeEfforts.LABELS.getValue(level))
        }
        return options
    }

    /** `opus`, `opus[1m]`, `claude-opus-4-7` → `opus` (`getClaudeModelFamily`). */
    private fun claudeModelFamily(value: String): String =
        value.removePrefix("claude-").split('-', '[').first()

    /**
     * `getClaudeModelChoices` + `getClaudeModelOptions`: Default first, a
     * synthetic row for a current model the catalog does not list, then each
     * family's newest model, then earlier versions in [OTHER_MODELS_GROUP].
     * An empty catalog falls back to the static presets.
     */
    fun claudeCatalogModelOptions(
        catalog: List<ClaudeModelSummary>,
        currentModel: String?,
    ): List<CatalogOption> {
        if (catalog.isEmpty()) return claudeModelOptions(currentModel)
        val families = mutableSetOf<String>()
        val main = mutableListOf<CatalogOption>()
        val other = mutableListOf<CatalogOption>()
        catalog.filter { it.value != "default" }.forEach { row ->
            val label = row.displayName ?: row.value
            if (families.add(claudeModelFamily(row.value))) {
                main += CatalogOption(row.value, label)
            } else {
                other += CatalogOption(row.value, label, group = OTHER_MODELS_GROUP)
            }
        }
        val options = mutableListOf(CatalogOption(value = null, label = claudeDefaultModelLabel(catalog)))
        val normalized = normalizeClaudeModel(currentModel)
        if (normalized != null && (main + other).none { it.value == normalized }) {
            options += CatalogOption(normalized, ClaudeModels.label(normalized) ?: normalized)
        }
        return options + main + other
    }

    /**
     * `getClaudeDefaultModelName` + `formatClaudeDefaultModelLabel` (SOF-53):
     * `Default (Opus 5.5)` when the catalog says which model Default resolves to.
     */
    fun claudeDefaultModelLabel(catalog: List<ClaudeModelSummary>): String {
        val resolved = catalog.firstOrNull { it.value == "default" }?.resolvedModel ?: return "Default"
        val name = catalog.firstOrNull { it.value != "default" && it.resolvedModel == resolved && it.displayName != null }
            ?.displayName
        return if (name != null) "Default ($name)" else "Default"
    }

    /** `getClaudeEffortLevelsForModel` (null model = the session default). */
    fun claudeEffortLevels(catalog: List<ClaudeModelSummary>, model: String?): List<String>? =
        catalog.firstOrNull { it.value == (normalizeClaudeModel(model) ?: "default") }?.effortLevels

    /** `getClaudeDefaultEffortForModel` (null model = the session default). */
    fun claudeDefaultEffort(catalog: List<ClaudeModelSummary>, model: String?): String? =
        catalog.firstOrNull { it.value == (normalizeClaudeModel(model) ?: "default") }?.defaultEffort
}

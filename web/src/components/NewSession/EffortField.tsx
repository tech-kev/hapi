import { useTranslation } from '@/lib/use-translation'
import { SelectControl } from '@/components/ui/select-control'
import type { LaunchEffort } from './types'
import { CLAUDE_EFFORT_OPTIONS } from './types'

export type EffortFieldProps = {
    effort: LaunchEffort
    onEffortChange: (value: string) => void
    isDisabled: boolean
    /** Launch-effort options the selected Claude model accepts; undefined = every level. */
    claudeOptions?: Array<{ value: string; label: string }>
}

/** Effort section of the create-session form (Claude launch effort). */
export function EffortField(props: EffortFieldProps) {
    const { t } = useTranslation()
    const options = props.claudeOptions ?? CLAUDE_EFFORT_OPTIONS

    return (
        <div className="flex flex-col gap-1.5 px-3 py-3">
            <label className="text-xs font-medium text-[var(--app-hint)]">
                {t('newSession.effort')}{' '}
                <span className="font-normal">({t('newSession.model.optional')})</span>
            </label>
            <SelectControl
                value={props.effort}
                onChange={(e) => props.onEffortChange(e.target.value)}
                disabled={props.isDisabled}
                className="py-2 pl-3 text-sm rounded-lg border border-[var(--app-divider)] bg-[var(--app-bg)] text-[var(--app-text)] focus:outline-none focus:ring-2 focus:ring-[var(--app-link)] disabled:opacity-50"
            >
                {options.map((option) => (
                    <option key={option.value} value={option.value}>
                        {option.label}
                    </option>
                ))}
            </SelectControl>
        </div>
    )
}

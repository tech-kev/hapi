import {
    getPermissionModeLabel,
    getPermissionModesForFlavor,
    type PermissionMode
} from '@hapi/protocol'
import { useTranslation } from '@/lib/use-translation'
import { SelectControl } from '@/components/ui/select-control'

export type PermissionFieldProps = {
    value: PermissionMode
    isDisabled: boolean
    onChange: (value: PermissionMode) => void
}

/** Permission section of the create-session form: Claude's native permission modes. */
export function PermissionField(props: PermissionFieldProps) {
    const { t } = useTranslation()
    const options = getPermissionModesForFlavor('claude')
    return (
        <div className="flex flex-col gap-1.5 px-3 py-3">
            <label className="text-xs font-medium text-[var(--app-hint)]">
                {t('misc.permissionMode')}
            </label>
            <SelectControl
                value={props.value}
                onChange={(event) => props.onChange(event.target.value as PermissionMode)}
                disabled={props.isDisabled}
                className="py-2 pl-3 text-sm rounded-lg border border-[var(--app-divider)] bg-[var(--app-bg)] text-[var(--app-text)] focus:outline-none focus:ring-2 focus:ring-[var(--app-link)] disabled:opacity-50"
            >
                {options.map((mode) => (
                    <option key={mode} value={mode}>
                        {getPermissionModeLabel(mode)}
                    </option>
                ))}
            </SelectControl>
        </div>
    )
}

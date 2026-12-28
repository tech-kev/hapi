import { useAuiState } from '@assistant-ui/react'
import { formatMessageTimestamp, formatMessageTimestampTitle } from '@/chat/presentation'
import { isLastMessagePart } from '@/lib/assistant-runtime'
import { cn } from '@/lib/utils'

type MessageTimestampProps = {
    className?: string
}

export function MessageTimestamp(props: MessageTimestampProps) {
    const createdAt = useAuiState((s) => s.message.createdAt)

    return <Timestamp date={createdAt} className={props.className} />
}

/**
 * Arrival time under an intermediate agent text. assistant-ui joins a whole
 * response into one card whose footer shows a single time, so every text
 * before the card's last part carries its own.
 */
export function MessagePartTimestamp(props: { partId: string; createdAt: number }) {
    const isLast = useAuiState((s) => isLastMessagePart(s.message.content, props.partId))
    if (isLast) return null

    return (
        <div
            data-hapi-share-exclude="true"
            data-testid="message-part-timestamp"
            className="mt-1 flex select-none text-[10px] leading-none text-[var(--app-hint)]"
        >
            <Timestamp date={new Date(props.createdAt)} />
        </div>
    )
}

function Timestamp(props: { date: Date; className?: string }) {
    return (
        <time
            dateTime={props.date.toISOString()}
            title={formatMessageTimestampTitle(props.date)}
            className={cn('tabular-nums', props.className)}
        >
            {formatMessageTimestamp(props.date)}
        </time>
    )
}

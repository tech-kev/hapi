export interface HubInstance {
    stop(): Promise<void>
}

export function startHub(): Promise<HubInstance>

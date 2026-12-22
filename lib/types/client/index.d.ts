import * as React from 'react';
type AnyRec = Record<string, any>;
declare function CodexChatPage(): React.ReactElement;
declare function MuseChatPage(): React.ReactElement;
declare function AgentsPage(): React.ReactElement;
declare function apply(ctx: AnyRec): void;
export { apply };
export declare const inject: string[];
export { AgentsPage, CodexChatPage, MuseChatPage };
declare global {
    interface Window {
        __ModuleLoader__?: {
            load: (entry: {
                id: string;
                factory: (require: (id: string) => any) => unknown;
            }) => void;
        };
    }
}
//# sourceMappingURL=index.d.ts.map
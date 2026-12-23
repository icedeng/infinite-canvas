import { AudioLines, Image, Type, Video } from "lucide-react";
import { Badge } from "@infinite-canvas/plugin-sdk/ui/badge";
import { scriptCapabilities, taskKinds } from "@infinite-canvas/shared/wayvia";
import type { DraftModel } from "../model-protocol";

const icons = { text: Type, image: Image, video: Video, audio: AudioLines };

export function ModelType({ scriptId }: { scriptId: DraftModel["scriptId"] }) {
    const kind = scriptCapabilities[scriptId];
    const Icon = icons[kind];
    return <Badge variant="secondary" className="h-6 rounded-md"><Icon aria-hidden />{taskKinds[kind]}</Badge>;
}

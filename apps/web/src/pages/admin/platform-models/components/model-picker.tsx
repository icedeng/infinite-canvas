import { useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { cloudScriptLabels } from "@infinite-canvas/shared/wayvia";
import { suggestedScript, type DraftModel } from "../model-protocol";
import { ModelType } from "./model-type";

export function ModelPicker({ choices, models, onAdd }: {
    choices: string[];
    models: DraftModel[];
    onAdd: (names: string[]) => void;
}) {
    const [query, setQuery] = useState("");
    const [selected, setSelected] = useState(new Set<string>());
    const existing = new Map(models.map(model => [model.name.trim(), model.scriptId]));
    const keyword = query.trim().toLowerCase();
    const visible = choices.filter(name => name.toLowerCase().includes(keyword));
    const available = visible.filter(name => !existing.has(name));
    const checked = available.filter(name => selected.has(name)).length;

    function toggle(names: string[], value: boolean) {
        const next = new Set(selected);
        for (const name of names) {
            if (value) next.add(name);
            else next.delete(name);
        }
        setSelected(next);
    }

    return <DialogContent className="max-h-[90dvh] grid-rows-[auto_auto_minmax(0,1fr)_auto] gap-3 sm:max-w-2xl">
        <DialogHeader>
            <DialogTitle>批量添加模型</DialogTitle>
            <DialogDescription>共拉取 {choices.length} 个模型。新模型按名称预选协议，添加后可手动调整。</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
            <Input type="search" aria-label="搜索模型 ID" placeholder="搜索模型 ID" value={query}
                onChange={event => setQuery(event.target.value)} />
            <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" disabled={!available.length} checked={!!available.length && checked === available.length}
                    ref={node => { if (node) node.indeterminate = checked > 0 && checked < available.length; }}
                    onChange={event => toggle(available, event.target.checked)} />
                全选当前结果（{available.length} 个可添加）
            </label>
        </div>
        <div className="min-h-0 divide-y overflow-y-auto overscroll-contain border-y">
            {visible.map(name => {
                const configured = existing.get(name);
                const scriptId = configured ?? suggestedScript(name);
                return <label key={name} className="flex cursor-pointer items-center gap-2 py-2 pr-2 text-sm hover:bg-muted/50 has-disabled:cursor-default has-disabled:text-muted-foreground">
                    <input type="checkbox" disabled={!!configured} checked={!!configured || selected.has(name)}
                        onChange={event => toggle([name], event.target.checked)} />
                    <span className="min-w-0 flex-1 break-all">{name}</span>
                    {configured && <span className="text-xs">已添加</span>}
                    <ModelType scriptId={scriptId} />
                    <span className="hidden w-36 text-xs text-muted-foreground sm:block">{cloudScriptLabels[scriptId]}</span>
                </label>;
            })}
            {!visible.length && <p className="py-8 text-center text-sm text-muted-foreground">{choices.length ? "没有匹配的模型" : "该渠道未返回模型，可关闭后手动添加。"}</p>}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
            <span role="status" className="mr-auto text-sm text-muted-foreground">已选 {selected.size} 个</span>
            <Button type="button" variant="ghost" onClick={() => setSelected(new Set())} disabled={!selected.size}>清空选择</Button>
            <Button type="button" disabled={!selected.size} onClick={() => onAdd(choices.filter(name => selected.has(name)))}>添加所选</Button>
        </div>
    </DialogContent>;
}

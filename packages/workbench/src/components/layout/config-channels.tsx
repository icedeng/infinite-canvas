import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { ExternalLink, Plus, Trash2 } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { useEffect, useState } from "react";
import { channels as adapter } from "@workbench/services/channels/runtime";
import { platformPrefix, type ChannelCatalog } from "@infinite-canvas/shared/wayvia";
import { storage } from "@workbench/services/storage/runtime";
import { toast } from "sonner";
import type { ModelChannel } from "@infinite-canvas/shared/channels";
import { channelSponsors, type ChannelSponsor } from "@workbench/constant/channel-sponsors";
import { createModelChannel, createModelGroup, normalizeChannelModels, updateChannels, useConfigStore } from "@workbench/stores/use-config-store";
import { FadeContent, MOTION_TAB_SPRING, SpotlightCard } from "@workbench/components/ui/react-bits";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { ChannelEditorPanel } from "./channel-editor-panel";
import { ChannelRemoveConfirmation } from "./channel-remove-confirmation";
import styles from "./app-config-modal.module.css";
import "./config-network.css";

export function ConfigChannels({ signal }: { signal: AbortSignal }) {
    const config = useConfigStore((state) => state.config);
    const cloud = storage.kind === "cloud";
    const [catalog,setCatalog] = useState<ChannelCatalog>();
    const [catalogError,setCatalogError] = useState(false);
    useEffect(() => {
        if (!cloud || !adapter.catalog) return;
        const controller = new AbortController();
        void adapter.catalog(controller.signal).then(setCatalog,() => {
            if (!controller.signal.aborted) setCatalogError(true);
        });
        return () => controller.abort();
    },[cloud]);
    const [address, setAddress] = useState<{ id: string; url: string }>();
    const requestedSelection = useConfigStore((state) => state.configSelection);
    const channels = cloud ? config.channels.filter(channel => !channel.id.startsWith(platformPrefix)) : config.channels;
    const selectedChannel = channels.find((channel) => channel.id === requestedSelection.channelId) ?? channels[0];
    const groupId = selectedChannel?.groups.find((group) => group.id === requestedSelection.groupId)?.id ?? selectedChannel?.groups[0]?.id;
    // 只有当前渠道真正有了模型才切到分组与模型列表；名称、地址、密钥的变化都留在赞助商视图。
    const newChannel = Boolean(selectedChannel && !selectedChannel.groups.some((group) => group.models.length));
    const saveChannels = (next: ModelChannel[]) => {
        if (signal.aborted) return;
        const platform = cloud ? useConfigStore.getState().config.channels.filter(channel => channel.id.startsWith(platformPrefix)) : [];
        const personal = cloud ? next.filter(channel => !channel.id.startsWith(platformPrefix)) : next;
        void updateChannels([...personal, ...platform]).catch(() => {
            if (!signal.aborted) toast.error("渠道尚未保存，请检查连接后重新修改，或刷新后重试。", { ...workbenchMessageOptions.error, id: "channel-save" });
        });
    };
    const updateChannel = (channel: ModelChannel) => {
        const next = { ...channel, groups: channel.groups.map((group) => ({ ...group, models: normalizeChannelModels(group.models) })) };
        saveChannels(useConfigStore.getState().config.channels.map((item) => item.id === channel.id ? next : item));
    };
    const addChannel = () => {
        const channel = createModelChannel({ name: `渠道 ${channels.length + 1}` });
        saveChannels([...channels, channel]);
        useConfigStore.setState({ configSelection: { tab: "builtin:channels", channelId: channel.id, groupId: channel.groups[0]?.id } });
    };
    const applySponsor = (sponsor: ChannelSponsor | ChannelCatalog["templates"][number]) => {
        if (!selectedChannel) return;
        const current = useConfigStore.getState().config.channels.find((channel) => channel.id === selectedChannel.id);
        if (!current || signal.aborted) return;
        if (cloud && current.groups.some(group => group.hasApiKey || group.apiKey)) {
            toast.error("更换服务地址前，请移除当前渠道各分组的密钥。", workbenchMessageOptions.error);
            return;
        }
        if ("listFormat" in sponsor) {
            const groups = current.groups.length ? current.groups.map(group => group.id===groupId ? {...group,listFormat:sponsor.listFormat} : group)
                : [createModelGroup({name:"默认分组",listFormat:sponsor.listFormat})];
            setAddress(undefined);
            updateChannel({...current,name:sponsor.name,baseUrl:sponsor.baseUrl,groups});
            return;
        }
        updateChannel({ ...current, name: sponsor.name, baseUrl: sponsor.baseUrl });
        toast.success(`当前已切换到「${sponsor.name}」赞助商渠道`, { ...workbenchMessageOptions.success, id: "channel-sponsor" });
    };
    const addGroup = (channel: ModelChannel) => {
        const group = createModelGroup({ name: `分组 ${channel.groups.length + 1}` });
        updateChannel({ ...channel, groups: [...channel.groups, group] });
        useConfigStore.setState({ configSelection: { tab: "builtin:channels", channelId: channel.id, groupId: group.id } });
    };
    const deleteChannel = (id: string) => {
        if (channels.length <= 1 && channels.some((channel) => channel.id === id)) {
            toast.warning("至少保留一个渠道", workbenchMessageOptions.warning);
            return;
        }
        saveChannels(channels.filter((channel) => channel.id !== id));
        if (selectedChannel?.id === id) useConfigStore.setState({ configSelection: { tab: "builtin:channels" } });
    };
    const deleteGroup = (channel: ModelChannel, id: string) => {
        const groups = channel.groups.filter((group) => group.id !== id);
        updateChannel({ ...channel, groups });
        if (selectedChannel?.id === channel.id && groupId === id) useConfigStore.setState({ configSelection: { tab: "builtin:channels", channelId: channel.id, groupId: groups[0]?.id } });
    };

    const chooseChannel = (id: string) => useConfigStore.setState({ configSelection: { tab: "builtin:channels", channelId: id, groupId: channels.find((channel) => channel.id === id)!.groups[0]?.id } });
    const chooseGroup = (id: string) => useConfigStore.setState({ configSelection: { tab: "builtin:channels", channelId: selectedChannel!.id, groupId: id } });
    const [hoveredChannelId, setHoveredChannelId] = useState<string | null>(null);
    const [hoveredGroupId, setHoveredGroupId] = useState<string | null>(null);
    return <div className={`${styles.channels} flex min-h-0 flex-1 flex-col`}>
        <div data-channel-navigation className="settings-network generation-workspace-controls shrink-0 border-b border-(--channel-line) p-3 lg:hidden">
            <div className="mb-2 flex items-center justify-between text-xs"><span>渠道</span><Button type="button" variant="ghost" size="xs" aria-label="新增渠道" className="w-6 px-0!" onClick={addChannel}><Plus aria-hidden className="size-3.5" /></Button></div>
            <div className="flex items-center gap-2">
                <Select value={selectedChannel?.id} onValueChange={chooseChannel}>
                    <SelectTrigger aria-label="选择渠道" className={styles.channelSelect}><SelectValue placeholder="选择渠道" /></SelectTrigger>
                    <SelectContent>{channels.map((channel) => <SelectItem key={channel.id} value={channel.id}>{channel.name}</SelectItem>)}</SelectContent>
                </Select>
                {selectedChannel && <RemoveNavigationItem key={selectedChannel.id} title="删除渠道" label={`删除渠道 ${selectedChannel.name}`} question={`删除渠道「${selectedChannel.name}」及全部分组？`} onConfirm={() => deleteChannel(selectedChannel.id)} />}
            </div>
        </div>
        <div className="flex min-h-0 flex-1">
            <div data-channel-navigation className="settings-network generation-workspace-controls hidden w-44 shrink-0 flex-col border-r border-(--channel-line) lg:flex">
                <div className="flex h-14 shrink-0 items-center justify-between px-4"><h2 className="m-0 text-sm font-semibold">渠道</h2><Button type="button" variant="ghost" size="xs" className="w-6 px-0!" aria-label="新增渠道" title="新增渠道" onClick={addChannel}><Plus aria-hidden className="size-4" /></Button></div>
                <LayoutGroup id="config-channels-list">
                    <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain px-2 pb-3" onMouseLeave={() => setHoveredChannelId(null)}>
                        {channels.map((channel) => {
                            const active = selectedChannel?.id === channel.id;
                            return <div key={channel.id} className={styles.channelOption} data-active={active} onMouseEnter={() => setHoveredChannelId(channel.id)}>
                                <AnimatePresence>
                                    {hoveredChannelId === channel.id && !active ? (
                                        <motion.span layoutId="config-channel-hover" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ layout: MOTION_TAB_SPRING, opacity: { duration: 0.14 } }} aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-lg bg-foreground/[0.04]" />
                                    ) : null}
                                </AnimatePresence>
                                {active ? <motion.span layoutId="config-channel-active" transition={MOTION_TAB_SPRING} aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-lg bg-(--settings-hover)" /> : null}
                                <button type="button" className={`${styles.channelName} relative z-10 cursor-pointer py-2 text-left text-sm font-medium`} aria-current={active} title={channel.name} onClick={() => chooseChannel(channel.id)}>{channel.name}</button>
                                <span className="relative z-10"><RemoveNavigationItem compact title="删除渠道" label={`删除渠道 ${channel.name}`} question={`删除渠道「${channel.name}」及全部分组？`} onConfirm={() => deleteChannel(channel.id)} /></span>
                            </div>;
                        })}
                    </div>
                </LayoutGroup>
            </div>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                {selectedChannel ? <div className="settings-network generation-workspace-controls shrink-0 border-b border-(--channel-line) p-4">
                    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                        <label className="grid min-w-0 gap-1.5 text-xs font-medium">渠道名称<Input className="settings-network-field text-sm! font-normal!" value={selectedChannel.name} onChange={(event) => updateChannel({ ...selectedChannel, name: event.target.value })} /></label>
                        <label className="grid min-w-0 gap-1.5 text-xs font-medium">服务地址<Input className="settings-network-field text-sm! font-normal!"
                            value={address?.id === selectedChannel.id ? address.url : selectedChannel.baseUrl}
                            readOnly={cloud && selectedChannel.groups.some(group => group.hasApiKey || !!group.apiKey)}
                            onChange={event => cloud ? setAddress({ id: selectedChannel.id, url: event.target.value }) : updateChannel({ ...selectedChannel, baseUrl: event.target.value })}
                            onBlur={() => {
                                if (address?.id !== selectedChannel.id) return;
                                setAddress(undefined);
                                const baseUrl = address.url.trim();
                                if (baseUrl && (!URL.canParse(baseUrl) || new URL(baseUrl).protocol !== "https:" || /[?#@]/.test(baseUrl))) {
                                    toast.error("请填写不含凭据和查询参数的 HTTPS 服务地址。", workbenchMessageOptions.error);
                                    return;
                                }
                                updateChannel({ ...selectedChannel, baseUrl });
                            }} placeholder="https://api.example.com" /></label>
                        {cloud && <p className="col-span-full text-xs text-(--channel-secondary)">密钥保存在服务器。更换服务地址前，请先移除所有分组的密钥。生成时会将提示词和选中的参考素材发送到该服务。</p>}
                    </div>
                </div> : null}
                {!newChannel ? <div data-channel-navigation className="settings-network generation-workspace-controls shrink-0 border-b border-(--channel-line) p-3 lg:hidden">
                    <div className="mb-2 flex items-center justify-between text-xs"><span>Key 分组</span><Button type="button" variant="ghost" size="xs" className="w-6 px-0!" aria-label="新增分组" disabled={!selectedChannel} onClick={() => addGroup(selectedChannel!)}><Plus aria-hidden className="size-3.5" /></Button></div>
                    <div className="flex items-center gap-2">
                        <Select value={groupId} onValueChange={chooseGroup} disabled={!selectedChannel}>
                            <SelectTrigger aria-label="选择 Key 分组" className={styles.channelSelect}><SelectValue placeholder="选择分组" /></SelectTrigger>
                            <SelectContent>{(selectedChannel?.groups ?? []).map((group) => <SelectItem key={group.id} value={group.id}>{group.name}</SelectItem>)}</SelectContent>
                        </Select>
                        {selectedChannel && groupId && <RemoveNavigationItem key={groupId} title="删除分组" label="删除当前分组" question="删除此分组及其中的模型？" onConfirm={() => deleteGroup(selectedChannel, groupId)} />}
                    </div>
                </div> : null}
                <div className="flex min-h-0 flex-1">
                    {!newChannel ? <div data-channel-navigation className="settings-network generation-workspace-controls hidden w-40 shrink-0 flex-col border-r border-(--channel-line) lg:flex">
                        <div className="flex h-14 shrink-0 items-center justify-between px-4"><h2 className="m-0 text-sm font-semibold">Key 分组</h2><Button type="button" variant="ghost" size="xs" className="w-6 px-0!" aria-label="新增分组" title="新增分组" disabled={!selectedChannel} onClick={() => addGroup(selectedChannel!)}><Plus aria-hidden className="size-4" /></Button></div>
                        <LayoutGroup id={`config-groups-list-${selectedChannel?.id ?? "none"}`}>
                            <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain px-2 pb-3" onMouseLeave={() => setHoveredGroupId(null)}>
                                {selectedChannel ? <>
                                    {selectedChannel.groups.map((group) => {
                                        const active = groupId === group.id;
                                        return <div key={group.id} className={styles.channelOption} data-active={active} onMouseEnter={() => setHoveredGroupId(group.id)}>
                                            <AnimatePresence>
                                                {hoveredGroupId === group.id && !active ? (
                                                    <motion.span layoutId="config-group-hover" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ layout: MOTION_TAB_SPRING, opacity: { duration: 0.14 } }} aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-lg bg-foreground/[0.04]" />
                                                ) : null}
                                            </AnimatePresence>
                                            {active ? <motion.span layoutId="config-group-active" transition={MOTION_TAB_SPRING} aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-lg bg-(--settings-hover)" /> : null}
                                            <button type="button" className={`${styles.channelName} relative z-10 cursor-pointer py-2 text-left text-sm`} aria-current={active} title={group.name} onClick={() => chooseGroup(group.id)}>{group.name}</button>
                                            <span className="relative z-10"><RemoveNavigationItem compact title="删除分组" label={`删除分组 ${group.name}`} question={`删除分组「${group.name}」及其中的模型？`} onConfirm={() => deleteGroup(selectedChannel, group.id)} /></span>
                                        </div>;
                                    })}
                                    {!selectedChannel.groups.length ? <p className="px-2 text-xs text-muted-foreground">点击 + 新增分组</p> : null}
                                </> : <p className="px-2 text-xs text-muted-foreground">请先选择渠道</p>}
                            </div>
                        </LayoutGroup>
                    </div> : null}
                    <div className="min-h-0 min-w-0 flex-1">
                        {selectedChannel ? <FadeContent key={`${selectedChannel.id}:${groupId ?? ""}`} y={5} duration={0.18} className="h-full min-h-0">
                            <ChannelEditorPanel channel={selectedChannel} groupId={groupId} onChange={updateChannel} newChannel={newChannel} catalog={catalog}
                                sponsors={newChannel ? <ChannelSponsorPicker onPick={applySponsor} templates={cloud ? catalog?.templates ?? [] : undefined}
                                    message={catalogError ? "暂时无法加载推荐，请手动填写服务地址。" : !catalog ? "正在读取推荐渠道…" : "暂无推荐渠道，可手动填写服务地址。"} /> : undefined} />
                        </FadeContent> : <div className="flex h-full flex-col">
                            <h2 className="m-0 flex h-14 shrink-0 items-center border-b border-(--channel-line) px-4 text-sm font-semibold">模型</h2>
                            <div className="flex flex-1 items-center justify-center px-6 text-sm text-muted-foreground">选择渠道和分组，管理模型及调用方式。</div>
                        </div>}
                    </div>
                </div>
            </div>
        </div>
    </div>;
}

function ChannelSponsorPicker({ onPick,templates,message }: {
    onPick:(sponsor:ChannelSponsor | ChannelCatalog["templates"][number]) => void;
    templates?:ChannelCatalog["templates"];message:string;
}) {
    return <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-w-0 shrink-0 items-center justify-between gap-4">
            <h2 className="m-0 shrink-0 text-sm font-semibold">{templates ? "推荐渠道" : "赞助商渠道"}</h2>
            <p className="m-0 min-w-0 text-right text-xs text-(--channel-secondary)">{templates
                ? "选择后复制名称、地址和列表格式。请核对服务域名后再填写密钥。"
                : "选择后自动填写渠道名称和服务地址，也可在上方手动填写地址，填写 API Key 后拉取模型列表。"}</p>
        </div>
        <div className="thin-scrollbar mt-4 grid min-h-0 flex-1 content-start gap-3 overflow-y-auto overscroll-contain pr-1 sm:grid-cols-2">
            {templates?.length===0 && <p role="status" className="col-span-full text-sm text-(--channel-secondary)">{message}</p>}
            {(templates ?? channelSponsors).map((sponsor) => {
                return <SpotlightCard key={sponsor.id} className="flex min-w-0 items-center rounded-xl border border-(--channel-line) transition-[transform,background-color] duration-200 hover:-translate-y-0.5 hover:bg-(--settings-hover)">
                    <button type="button" onClick={() => onPick(sponsor)} className="flex min-w-0 flex-1 items-center gap-3 p-3 text-left">
                        {sponsor.logo && <span className="flex h-10 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg px-2 dark:bg-stone-200"><img src={sponsor.logo} alt="" fetchPriority="high" className="h-7 max-w-full object-contain" /></span>}
                        <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-semibold">{sponsor.name}</span>
                            <span className="mt-0.5 block truncate text-xs text-(--channel-secondary)">{sponsorHost(sponsor.baseUrl)} · {sponsor.description}</span>
                        </span>
                    </button>
                    <div className="mr-3 flex shrink-0 items-center gap-2">
                        <Button type="button" variant="outline" size="xs" aria-label={`打开 ${sponsor.name} 官网`} title={`打开 ${sponsor.name} 官网`}
                            onClick={() => window.open(sponsor.website, "_blank", "noopener,noreferrer")}>
                            <ExternalLink aria-hidden className="size-3" />官网
                        </Button>
                        <Button type="button" size="xs" onClick={() => onPick(sponsor)}>使用</Button>
                    </div>
                </SpotlightCard>;
            })}
        </div>
    </div>;
}

function sponsorHost(baseUrl: string) {
    try {
        return new URL(baseUrl).host;
    } catch {
        return baseUrl;
    }
}

function RemoveNavigationItem({ title, label, question, compact, onConfirm }: { title: string; label: string; question: string; compact?: boolean; onConfirm: () => void }) {
    return <ChannelRemoveConfirmation question={question} onConfirm={onConfirm}>
        <Button type="button" variant="ghost" size={compact ? "xs" : "default"} aria-label={label} title={title}
            className={`${styles.channelDelete} ${compact ? "w-6" : "w-8"} px-0!`}><Trash2 aria-hidden className={compact ? "size-3.5" : "size-4"} /></Button>
    </ChannelRemoveConfirmation>;
}

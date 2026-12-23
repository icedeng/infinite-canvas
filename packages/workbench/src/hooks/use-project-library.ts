import { useInfiniteQuery } from "@tanstack/react-query";
import { useCanvasStore, type CanvasProject } from "@workbench/stores/canvas/use-canvas-store";
import { storage } from "@workbench/services/storage/runtime";
import type { ProjectSummary } from "@infinite-canvas/shared/wayvia";

export type LibraryProject = CanvasProject | ProjectSummary;
export const projectListKey = ["project-library"] as const;

/** 列表摘要不能进入编辑器的文档保存队列。首页、侧栏和画布库复用同一分页缓存。 */
export function useProjectLibrary() {
    const local = useCanvasStore(state => state.projects);
    const hydrated = useCanvasStore(state => state.hydrated);
    const library = storage.projects.library;
    const query = useInfiniteQuery({
        queryKey: projectListKey,
        enabled: !!library,
        initialPageParam: "",
        queryFn: ({ pageParam, signal }) => library!.list(pageParam, signal),
        getNextPageParam: page => page.next,
        refetchOnWindowFocus: true,
    });
    const projects: LibraryProject[] = library ? query.data?.pages.flatMap(page => page.items) ?? [] : local;
    return { projects, hydrated: hydrated && (!library || !!query.data), query, library };
}

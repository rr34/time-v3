import { useEffect, useState } from "react";
import type { BodiesDict, ImagesSet } from "../types/interfaces";

export type ClockGalleryStage = "photos" | "sky" | "ready";

interface UseClockGalleryOptions {
  enabled?: boolean;
  imagesSetOverride?: ImagesSet;
}

interface GroupQuery {
  groupSlug?: string | null;
  groupId?: number | null;
  tagFilters?: { TagsInclude: string[]; TagsExclude: string[] };
}

export function useClockGalleryData(
  moments: string[],
  groupQuery: GroupQuery,
  MagRankAllMax: number,
  LatDecFilter: boolean,
  options: UseClockGalleryOptions = {}
) {
  const [imagesSet, setImagesSet] = useState<ImagesSet>({});
  const [photoIds, setPhotoIds] = useState<string[]>([]);
  const [astroData, setAstroData] = useState<BodiesDict>({});
  const [bodiesInImages, setBodiesInImages] = useState<Record<string, BodiesDict>>({});
  const [loadedMoments, setLoadedMoments] = useState<string[] | null>(null);
  const [stage, setStage] = useState<ClockGalleryStage>("photos");
  const [error, setError] = useState(false);

  const { groupSlug, groupId, tagFilters } = groupQuery;
  const hasTags = Boolean(tagFilters?.TagsInclude.length || tagFilters?.TagsExclude.length);
  const { enabled = true, imagesSetOverride } = options;

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;

    const fetchClockImageData = async () => {
      setError(false);
      try {
        if (!moments.length || (!groupSlug && !Number.isFinite(groupId) && !hasTags)) {
          setImagesSet({});
          setPhotoIds([]);
          setAstroData({});
          setBodiesInImages({});
          setLoadedMoments(null);
          return;
        }

        setStage("photos");
        let images = imagesSetOverride;
        if (!images || !Object.keys(images).length) {
          const group = groupSlug ? { group_slug: groupSlug } : (groupId == null ? {} : { group_id: groupId });
          const response = await fetch(`${import.meta.env.VITE_BACKEND_URL}/getimageslist/query`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...group, ...tagFilters, key_by: "photo_id" }),
            signal,
          });
          if (!response.ok) throw new Error(`getimageslist/query failed (${response.status}): ${await response.text()}`);
          images = await response.json() as ImagesSet;
        }

        if (signal.aborted) return;
        const ids = Object.keys(images);
        setImagesSet(images);
        setPhotoIds(ids);
        if (!ids.length) {
          setAstroData({});
          setBodiesInImages({});
          return;
        }

        setStage("sky");
        const response = await fetch(`${import.meta.env.VITE_BACKEND_URL}/awim/celestialinphotos`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            awims_dict: Object.fromEntries(Object.entries(images).map(([id, { awimTag }]) => [id, { awimTag }])),
            momentsarray: moments,
            requestlist: ["stars", "sun", "moon", "planets"],
            MagRankAllMax,
            LatDecFilter,
          }),
          signal,
        });
        if (!response.ok) throw new Error(`celestialinphotos failed (${response.status}): ${await response.text()}`);

        const data = await response.json();
        if (signal.aborted) return;
        if (!data["astro dict"] || !data["bodies in images dicts"]) {
          throw new Error(data.error || "Clock sky data was missing");
        }
        setAstroData(data["astro dict"]);
        setBodiesInImages(data["bodies in images dicts"]);
        setLoadedMoments(moments);
      } catch (err) {
        if (signal.aborted) return;
        console.error("Error fetching clock image data:", err);
        setError(true);
      } finally {
        if (!signal.aborted) setStage("ready");
      }
    };

    fetchClockImageData();
    return () => controller.abort();
  }, [moments, enabled, imagesSetOverride, groupId, groupSlug, tagFilters, hasTags, MagRankAllMax, LatDecFilter]);

  return { stage, error, photoIds, imagesSet, astroData, bodiesInImages, loadedMoments };
}

import { useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import * as api from "../api";
import { ApiError } from "../lib/api-error";
import type { MovieDetailsResponse, ShowDetailsResponse } from "../types";
import { DetailPageSkeleton } from "../components/SkeletonComponents";
import MovieDetail from "./title/MovieDetail";
import ShowDetail from "./title/ShowDetail";

type TitleDetailData = MovieDetailsResponse | ShowDetailsResponse;

export default function TitleDetailPage() {
  const { id } = useParams<{ id: string }>();

  const { t } = useTranslation();

  const { isLoading, isError, error, data, refetch } =
    useQuery<TitleDetailData>({
      queryKey: ["title-detail", id],
      enabled: !!id,
      queryFn: ({ signal }) => {
        const isShow = id!.startsWith("tv-");
        return isShow
          ? api.getShowDetails(id!, signal)
          : api.getMovieDetails(id!, signal);
      },
    });

  if (isLoading) {
    return <DetailPageSkeleton />;
  }

  if (data && data.title.object_type === "MOVIE") {
    return (
      <MovieDetail key={data.title.id} data={data as MovieDetailsResponse} />
    );
  }
  if (data && data.title.object_type === "SHOW") {
    return (
      <ShowDetail key={data.title.id} data={data as ShowDetailsResponse} />
    );
  }

  const notFound =
    !isError || (error instanceof ApiError && error.status === 404);
  return (
    <div className="flex flex-col items-center justify-center py-20">
      <div className="text-destructive select-text">
        {notFound ? t("titleDetail.notFound") : t("titleDetail.loadFailed")}
      </div>
      {!notFound && (
        <button
          type="button"
          onClick={() => void refetch()}
          className="inline-block mt-4 px-4 py-2 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground font-semibold text-sm transition-colors cursor-pointer"
        >
          {t("common.retry")}
        </button>
      )}
    </div>
  );
}

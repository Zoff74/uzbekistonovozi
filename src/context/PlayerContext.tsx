"use client";
// src/context/PlayerContext.tsx
import React, { createContext, useContext, useState, useCallback, useMemo } from "react";

export interface Track {
    id?: string;
    _id?: string;
    title: string;
    singer: string;
    audioUrl: string;
    videoUrl?: string;
    videoFileId?: string;
    fileSize?: number;
    cover?: string;
}

interface PlayerContextType {
    currentTrack: Track | null;
    isPlaying: boolean;
    playlist: Track[];
    playTrack: (track: Track, queue?: Track[]) => void;
    togglePlay: () => void;
    setIsPlaying: (playing: boolean) => void;
    closePlayer: () => void;
    nextTrack: () => void;
    prevTrack: () => void;
}

const PlayerContext = createContext<PlayerContextType | undefined>(undefined);

function getTrackKey(t: Track | null): string {
    if (!t) return "";
    return String(t._id || t.id || t.audioUrl || t.videoUrl || t.videoFileId || "");
}

function isSameMediaTrack(a: Track | null, b: Track): boolean {
    if (!a) return false;
    return (
        getTrackKey(a) === getTrackKey(b) &&
        a.audioUrl === b.audioUrl &&
        a.videoUrl === b.videoUrl &&
        a.videoFileId === b.videoFileId
    );
}

export function PlayerProvider({ children }: { children: React.ReactNode }) {
    const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
    const [isPlaying, setIsPlaying] = useState(false);
    const [playlist, setPlaylist] = useState<Track[]>([]);
    const [currentIndex, setCurrentIndex] = useState<number>(0);

    const playTrack = useCallback((track: Track, queue: Track[] = []) => {
        if (!track.audioUrl && !track.videoUrl && !track.videoFileId) {
            console.error("У трека нет ни audioUrl, ни videoUrl, ни videoFileId!", track);
            alert("Невозможно воспроизвести: медиафайл не найден");
            return;
        }
        const newPlaylist = queue.length > 0 ? queue : [track];
        const index = newPlaylist.findIndex((t) => getTrackKey(t) === getTrackKey(track));
        const resolvedIndex = index !== -1 ? index : 0;
        const sameTrack = isSameMediaTrack(currentTrack, track);

        setPlaylist(newPlaylist);
        setCurrentIndex(resolvedIndex);
        if (sameTrack) {
            setIsPlaying((playing) => !playing);
        } else {
            setCurrentTrack(track);
            setIsPlaying(true);
        }
    }, [currentTrack]);

    const togglePlay = useCallback(() => {
        if (!currentTrack) return;
        setIsPlaying((playing) => !playing);
    }, [currentTrack]);

    const closePlayer = useCallback(() => {
        setIsPlaying(false);
        setCurrentTrack(null);
        setPlaylist([]);
        setCurrentIndex(0);
    }, []);

    const nextTrack = useCallback(() => {
        if (playlist.length === 0) return;
        const nextIndex = (currentIndex + 1) % playlist.length;
        setCurrentIndex(nextIndex);
        setCurrentTrack(playlist[nextIndex]);
        setIsPlaying(true);
    }, [playlist, currentIndex]);

    const prevTrack = useCallback(() => {
        if (playlist.length === 0) return;
        const prev = (currentIndex - 1 + playlist.length) % playlist.length;
        setCurrentIndex(prev);
        setCurrentTrack(playlist[prev]);
        setIsPlaying(true);
    }, [playlist, currentIndex]);

    const value = useMemo(
        () => ({
            currentTrack,
            isPlaying,
            playlist,
            playTrack,
            togglePlay,
            setIsPlaying,
            closePlayer,
            nextTrack,
            prevTrack,
        }),
        [currentTrack, isPlaying, playlist, playTrack, togglePlay, closePlayer, nextTrack, prevTrack]
    );

    return (
        <PlayerContext.Provider value={value}>
            {children}
        </PlayerContext.Provider>
    );
}

export function usePlayer() {
    const context = useContext(PlayerContext);
    if (!context) throw new Error("usePlayer должен использоваться внутри PlayerProvider");
    return context;
}
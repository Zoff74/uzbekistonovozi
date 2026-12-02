"use client";
import React, { useState, useEffect, useRef } from "react";
import { tr } from "@/utils/translate";
interface InstrumentAutocompleteProps {
  value: string;
  onChange: (value: string, id: string) => void;
  placeholder?: string;
  category?: string;
}
function buildInstrumentSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9а-яўғқҳҷӯӣқçğşîâû -]/g, "").split(/\s+/).filter(Boolean).sort().join("-");
}
export default function InstrumentAutocomplete({
  value,
  onChange,
  placeholder = "Пианино, бас гитара, джембе...",
  category = "all",
}: InstrumentAutocompleteProps) {
  const [query, setQuery] = useState(value || "");
  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setQuery(value || "");
  }, [value]);
  const lastSegment = query.includes(",")
    ? query.slice(query.lastIndexOf(",") + 1).trim()
    : query.trim();
  useEffect(() => {
    const fetchSuggestions = async () => {
      if (!lastSegment || lastSegment.length < 1) {
        setSuggestions([]);
        return;
      }
      try {
        const res = await fetch(`/api/instruments?q=${encodeURIComponent(lastSegment)}&category=${category}`);
        const data = await res.json();
        if (data.success) {
          setSuggestions(data.instruments || []);
          setIsOpen(true);
        }
      } catch (err) {
        console.error("Error fetching instrument suggestions:", err);
      }
    };
    const timer = setTimeout(fetchSuggestions, 300);
    return () => clearTimeout(timer);
  }, [lastSegment, category]);
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);
  const emitSlugsForString = (text: string, fallbackId?: string) => {
    const parts = text.split(",").map((p) => p.trim()).filter(Boolean);
    if (parts.length === 1 && fallbackId) {
      return fallbackId;
    }
    return parts.map((p) => buildInstrumentSlug(p)).filter(Boolean).join(",");
  };
  const handleSelect = (instrument: any) => {
    let nextValue = instrument.name;
    if (query.includes(",")) {
      const prefix = query.slice(0, query.lastIndexOf(",") + 1);
      nextValue = `${prefix} ${instrument.name}`.trimStart();
    }
    setQuery(nextValue);
    onChange(nextValue, emitSlugsForString(nextValue, instrument._id));
    setIsOpen(false);
  };
  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setQuery(val);
    onChange(val, emitSlugsForString(val));
    setIsOpen(true);
  };
  return (
    <div className="relative w-full" ref={wrapperRef}>
      <input
        type="text"
        value={query}
        onChange={handleInputChange}
        onFocus={() => {
          if (suggestions.length > 0) setIsOpen(true);
        }}
        placeholder={placeholder}
        style={{ backgroundColor: "#000000", color: "#ffffff" }}
        className="p-3.5 border-2 rounded-xl w-full font-medium focus:outline-none transition-colors duration-300 border-[#39FF14]/50 focus:border-[#39FF14]"
        autoComplete="off"
      />
      {isOpen && suggestions.length > 0 && (
        <ul className="absolute z-50 w-full mt-1 bg-black border-2 border-[#39FF14]/50 rounded-xl shadow-2xl max-h-60 overflow-y-auto">
          {suggestions.map((item) => (
            <li
              key={item._id}
              onClick={() => handleSelect(item)}
              className="px-4 py-2.5 hover:bg-[#39FF14]/10 cursor-pointer flex justify-between items-center text-sm text-white transition-colors border-b border-neutral-800 last:border-b-0"
            >
              <span>{item.name}</span>
              <span className="text-xs text-[#FFDA09] bg-neutral-900 px-2 py-0.5 rounded-md border border-[#FFDA09]/30">
                {item.usageCount}{" "}
                {tr("мусиқачи", "musiqachi", "музыкант(ов)", "musician(s)")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
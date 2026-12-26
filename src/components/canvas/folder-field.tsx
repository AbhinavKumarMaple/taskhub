"use client";

import { useState } from "react";
import { Input, Select } from "@/components/ui/input";
import { folderKey, NO_FOLDER_LABEL } from "@/lib/canvas/folders";
import { MAX_FOLDER } from "@/lib/canvas/limits";

const NEW = "\u0000new";

/**
 * The folder of a canvas: pick one the Space already has, or type a new name. `value` is the folder
 * name and "" means no folder. `folders` are the Space's folders, in the order to show them.
 */
export function FolderField({ id, folders, value, onChange }: { id: string; folders: string[]; value: string; onChange: (name: string) => void }) {
  const known = folders.find((f) => folderKey(f) === folderKey(value));
  const [typing, setTyping] = useState(value !== "" && known === undefined);
  return (
    <div className="flex flex-col gap-2">
      <Select
        id={id}
        value={typing ? NEW : (known ?? "")}
        onChange={(e) => {
          const next = e.target.value;
          setTyping(next === NEW);
          onChange(next === NEW ? "" : next);
        }}
      >
        <option value="">{NO_FOLDER_LABEL}</option>
        {folders.map((f) => (
          <option key={f} value={f}>
            {f}
          </option>
        ))}
        <option value={NEW}>New folder</option>
      </Select>
      {typing && (
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Folder name"
          aria-label="New folder name"
          maxLength={MAX_FOLDER}
          autoFocus
        />
      )}
    </div>
  );
}

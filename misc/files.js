import fs from "fs";

// if the computer turns off while writing, the old file is still there
export const writeFileAtomic = (filename, text) => {
    const temporary = filename + ".tmp";
    fs.writeFileSync(temporary, text);
    try {
        fs.renameSync(temporary, filename);
    } catch(e) { // another program has it open, or it's a single file mounted in a container
        fs.writeFileSync(filename, text);
        fs.rmSync(temporary, {force: true});
    }
}

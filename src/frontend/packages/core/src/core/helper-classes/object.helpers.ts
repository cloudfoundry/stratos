/** Keys that must not be followed or written when walking untrusted objects. */
export const isUnsafeObjectKey = (key: string): boolean =>
  key === '__proto__' || key === 'constructor' || key === 'prototype';

class ObjectHelper {
    public getPath(object: any, path: string[]): any {
        try {
            return path.reduce((o, i) => o[i], object);
        } catch (_err) {
            return null;
        }
    }
    public getPathFromString(object: any, path: string, separator?: string): any {
        return this.getPath(object, path.split(separator || '.'));
    }
}

export const objectHelper = new ObjectHelper();

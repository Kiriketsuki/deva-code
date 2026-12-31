import * as NodeModule from "node:module";

function windowsAccess() {
  const koffi = NodeModule.createRequire(import.meta.url)("koffi") as typeof import("koffi");
  const kernel = koffi.load("kernel32.dll");
  const security = koffi.load("advapi32.dll");
  const free = kernel.func("void * __stdcall LocalFree(void *)");
  const attributes = kernel.func("uint32 __stdcall GetFileAttributesW(str16)");
  const processHandle = kernel.func("void * __stdcall GetCurrentProcess()");
  const close = kernel.func("int __stdcall CloseHandle(void *)");
  const token = security.func("int __stdcall OpenProcessToken(void *, uint32, _Out_ void **)");
  const info = security.func(
    "int __stdcall GetTokenInformation(void *, int, void *, uint32, _Out_ uint32 *)",
  );
  const sidText = security.func("int __stdcall ConvertSidToStringSidW(void *, _Out_ void **)");
  const read = security.func(
    "int __stdcall GetFileSecurityW(str16, uint32, void *, uint32, _Out_ uint32 *)",
  );
  const describe = security.func(
    "int __stdcall ConvertSecurityDescriptorToStringSecurityDescriptorW(void *, uint32, uint32, _Out_ void **, void *)",
  );
  const parse = security.func(
    "int __stdcall ConvertStringSecurityDescriptorToSecurityDescriptorW(str16, uint32, _Out_ void **, void *)",
  );
  const sa = koffi.struct({ size: "uint32", descriptor: "void *", inherit: "int" });
  const create = kernel.func("__stdcall", "CreateDirectoryW", "int", ["str16", koffi.pointer(sa)]);

  function takeText(ptr: unknown) {
    try {
      return koffi.decode.string16(ptr);
    } finally {
      free(ptr);
    }
  }

  const out = [null];
  if (!token(processHandle(), 8, out)) throw new Error("Cannot open process token.");
  const user = Buffer.alloc(1024);
  try {
    if (!info(out[0], 1, user, user.length, [0])) throw new Error("Cannot read token user.");
  } finally {
    close(out[0]);
  }
  if (!sidText(koffi.decode(user, "void *"), out)) throw new Error("Cannot identify store owner.");
  const sid = takeText(out[0]);
  const ace = "FA;;;" + sid + ")";
  return {
    checkPath(path: string) {
      if ((attributes(path) & 0x400) !== 0) throw new Error("Invalid store path.");
    },
    create(path: string) {
      if (!parse("O:" + sid + "D:P(A;OICI;" + ace, 1, out, null))
        throw new Error("Invalid private ACL.");
      try {
        if (!create(path, { size: koffi.sizeof(sa), descriptor: out[0], inherit: 0 }))
          throw new Error("Cannot create private directory.");
      } finally {
        free(out[0]);
      }
    },
    checkOwner(path: string, directory: boolean) {
      const descriptor = Buffer.alloc(4096);
      // OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION
      if (
        !read(path, 5, descriptor, descriptor.length, [0]) ||
        !describe(descriptor, 1, 5, out, null)
      )
        throw new Error("Cannot verify private ACL.");
      const acl = takeText(out[0]);
      const owner = "O:" + sid + "D:";
      const access = directory ? /^(?:P|AI)?\(A;OICI(?:ID)?;$/ : /^(?:AI)?\(A;(?:ID)?;$/;
      if (
        !acl.startsWith(owner) ||
        !acl.endsWith(ace) ||
        !access.test(acl.slice(owner.length, -ace.length))
      )
        throw new Error("Invalid private ACL.");
    },
  };
}

let access: ReturnType<typeof windowsAccess> | undefined;
export const windowsStoreAccess = () => (access ??= windowsAccess());

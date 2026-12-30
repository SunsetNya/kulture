// El codificador H.264 que trae Windows (Media Foundation), usado desde windows.ts. Lo compila PowerShell al vuelo: no se instala nada.
//
// Entra por la entrada estándar un fotograma detrás de otro: un byte (1 = empieza un grupo) y la imagen en NV12. Sale por la salida estándar, en el
// mismo orden, un paquete por fotograma: cuatro bytes con lo que mide y sus datos. Antes que nada sale un paquete vacío: «estoy listo».
//
// Cada grupo lo hace entero un codificador nuevo con un solo hilo, y van varios grupos a la vez: sale lo mismo con los hilos que sean, y también si se
// retoma a mitad por el principio de un grupo. A calidad constante, sin fotogramas que miren hacia delante: salen en el orden en que se ven.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

public static class KultureH264 {
  [DllImport("mfplat.dll")] static extern int MFStartup(uint version, uint flags);
  [DllImport("mfplat.dll")] static extern int MFCreateMediaType(out IntPtr type);
  [DllImport("mfplat.dll")] static extern int MFCreateMemoryBuffer(uint bytes, out IntPtr buffer);
  [DllImport("mfplat.dll")] static extern int MFCreateSample(out IntPtr sample);
  [DllImport("ole32.dll")] static extern int CoCreateInstance(ref Guid clsid, IntPtr outer, uint context, ref Guid iid, out IntPtr made);

  // Las llamadas, por su puesto en la tabla de cada interfaz
  delegate int Plain(IntPtr o);
  delegate int WithUint(IntPtr o, uint v);
  delegate int WithLong(IntPtr o, long v);
  delegate int WithPtr(IntPtr o, IntPtr p);
  delegate int PutUint(IntPtr o, ref Guid key, uint v);
  delegate int PutLong(IntPtr o, ref Guid key, ulong v);
  delegate int PutGuid(IntPtr o, ref Guid key, ref Guid v);
  delegate int PutValue(IntPtr o, ref Guid key, ref Value v);
  delegate int PutType(IntPtr o, uint stream, IntPtr type, uint flags);
  delegate int NextType(IntPtr o, uint stream, uint index, out IntPtr type);
  delegate int Info(IntPtr o, uint stream, out Room room);
  delegate int Message(IntPtr o, uint message, IntPtr param);
  delegate int Input(IntPtr o, uint stream, IntPtr sample, uint flags);
  delegate int Output(IntPtr o, uint flags, uint count, ref Slot slot, out uint status);
  delegate int Lock(IntPtr o, out IntPtr data, out uint most, out uint now);
  [StructLayout(LayoutKind.Sequential)] struct Slot { public uint Stream; public IntPtr Sample; public uint Status; public IntPtr Events; }
  [StructLayout(LayoutKind.Sequential)] struct Room { public uint Flags; public uint Size; public uint Align; }
  [StructLayout(LayoutKind.Explicit, Size = 24)] struct Value { [FieldOffset(0)] public ushort Kind; [FieldOffset(8)] public uint Number; }

  const int MORE = unchecked((int)0xC00D6D72), CHANGED = unchecked((int)0xC00D6D61), BUSY = unchecked((int)0xC00D36B5);
  static int W, H;
  static uint Num, Den, Quality;

  static T At<T>(IntPtr o, int i) { return (T)(object)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(o), i * IntPtr.Size), typeof(T)); }
  static void Ok(int hr, string what) { if (hr < 0) throw new Exception(what + " 0x" + hr.ToString("X8")); }

  static IntPtr Kind(string sub) {
    IntPtr t; Ok(MFCreateMediaType(out t), "tipo");
    PutGuid g = At<PutGuid>(t, 24); PutUint u = At<PutUint>(t, 21); PutLong l = At<PutLong>(t, 22);
    Guid k = new Guid("48eba18e-f8c9-4687-bf11-0a74c9f96a8f"), v = new Guid("73646976-0000-0010-8000-00AA00389B71"); Ok(g(t, ref k, ref v), "video");
    k = new Guid("f7e34c9a-42e8-4714-b74b-cb29d72c35e5"); v = new Guid(sub); Ok(g(t, ref k, ref v), "formato");
    k = new Guid("1652c33d-d6b2-4012-b834-72030849a37d"); Ok(l(t, ref k, ((ulong)W << 32) | (uint)H), "medidas");
    k = new Guid("c459a2e8-3d2c-4e44-b132-fee5156c7bb0"); Ok(l(t, ref k, ((ulong)Num << 32) | Den), "ritmo");
    k = new Guid("c6376a1e-8d0a-4027-be45-6d9a0ad39bb6"); Ok(l(t, ref k, (1UL << 32) | 1), "pixel cuadrado");
    k = new Guid("e2724bb8-e676-4806-b4b2-a8d6efb44ccd"); Ok(u(t, ref k, 2), "sin entrelazar");
    return t;
  }
  static void Set(IntPtr api, string key, uint v, bool must) {
    Guid k = new Guid(key); Value x = new Value(); x.Kind = 19; x.Number = v;
    int hr = At<PutValue>(api, 9)(api, ref k, ref x); if (must) Ok(hr, "ajuste " + key);
  }

  /// Un codificador recién hecho.
  class Coder : IDisposable {
    readonly IntPtr mft, api; readonly uint most; readonly Input give; readonly Output take; long n = 0;
    public Coder() {
      Guid clsid = new Guid("6ca50344-051a-4ded-9779-a43305165e35"), iid = new Guid("bf94c121-5b05-4e6f-8000-ba598961414d"), code = new Guid("901db4c7-31ce-41a2-85dc-8fa0bf41b8da");
      Ok(CoCreateInstance(ref clsid, IntPtr.Zero, 1, ref iid, out mft), "codificador"); Ok(Marshal.QueryInterface(mft, ref code, out api), "ajustes");
      Set(api, "1c0608e9-370c-4710-8a58-cb6181c42423", 3, true); // a calidad constante
      Set(api, "fcbf57a3-7ea5-4b0c-9644-69b40c39c391", Quality, true);
      Set(api, "8d390aac-dc5c-4200-b57f-814d04babab2", 0, true); // ninguno mira hacia delante
      Set(api, "95f31b26-95a4-41aa-9303-246a7fc6eef1", 100000, true); // un solo fotograma clave: el primero
      Set(api, "98332df8-03cd-476b-89fa-3f9e442dec9f", 50, false); // con 100 tarda el doble y no se nota
      Set(api, "b0c8bf60-16f7-4951-a30b-1db1609293d6", 1, false); // un hilo
      IntPtr o = Kind("34363248-0000-0010-8000-00AA00389B71"), i = Kind("3231564E-0000-0010-8000-00AA00389B71");
      Guid key = new Guid("20332624-fb0d-4d9e-bd0d-cbf6786c102e"); Ok(At<PutUint>(o, 21)(o, ref key, 20000000), "caudal"); key = new Guid("ad76a80b-2d5c-4e0b-b375-64e520137036"); Ok(At<PutUint>(o, 21)(o, ref key, 100), "perfil");
      Ok(At<PutType>(mft, 16)(mft, 0, o, 0), "salida"); Ok(At<PutType>(mft, 15)(mft, 0, i, 0), "entrada"); Marshal.Release(o); Marshal.Release(i);
      Room room; Ok(At<Info>(mft, 7)(mft, 0, out room), "sitio"); most = Math.Max(room.Size, (uint)(W * H * 3 / 2 + 65536));
      give = At<Input>(mft, 24); take = At<Output>(mft, 25); Tell(0x10000000); Tell(0x10000003);
    }
    void Tell(uint message) { Ok(At<Message>(mft, 23)(mft, message, IntPtr.Zero), "aviso"); }
    public void Add(byte[] frame, int from, int size, Action<byte[]> put) {
      IntPtr b, s, p; uint cap, len; Ok(MFCreateMemoryBuffer((uint)size, out b), "sitio"); Ok(At<Lock>(b, 3)(b, out p, out cap, out len), "sitio"); Marshal.Copy(frame, from, p, size); At<Plain>(b, 4)(b); At<WithUint>(b, 6)(b, (uint)size);
      Ok(MFCreateSample(out s), "muestra"); Ok(At<WithPtr>(s, 42)(s, b), "muestra"); At<WithLong>(s, 36)(s, n * 10000000L * Den / Num); At<WithLong>(s, 38)(s, 10000000L * Den / Num); n++;
      try { for (;;) { int hr = give(mft, 0, s, 0); if (hr == BUSY) { Drain(put); continue; } Ok(hr, "ProcessInput"); break; } } finally { Marshal.Release(b); Marshal.Release(s); }
      Drain(put);
    }
    public void End(Action<byte[]> put) { Tell(0x10000002); Tell(1); Drain(put); }
    void Drain(Action<byte[]> put) {
      for (;;) {
        IntPtr b, s, p; uint cap, len, status; Ok(MFCreateMemoryBuffer(most, out b), "sitio"); Ok(MFCreateSample(out s), "muestra"); Ok(At<WithPtr>(s, 42)(s, b), "muestra");
        try {
          Slot slot = new Slot { Sample = s }; int hr = take(mft, 0, 1, ref slot, out status); if (slot.Events != IntPtr.Zero) Marshal.Release(slot.Events);
          if (hr == MORE) return;
          if (hr == CHANGED) { IntPtr t; Ok(At<NextType>(mft, 14)(mft, 0, 0, out t), "otro formato"); Ok(At<PutType>(mft, 16)(mft, 0, t, 0), "otro formato"); Marshal.Release(t); continue; }
          Ok(hr, "ProcessOutput"); Ok(At<Lock>(b, 3)(b, out p, out cap, out len), "paquete"); byte[] data = new byte[len]; Marshal.Copy(p, data, 0, (int)len); At<Plain>(b, 4)(b); put(data);
        } finally { Marshal.Release(b); Marshal.Release(s); }
      }
    }
    public void Dispose() { Marshal.Release(api); Marshal.Release(mft); }
  }

  class Group { public readonly BlockingCollection<byte[]> Frames = new BlockingCollection<byte[]>(), Packets = new BlockingCollection<byte[]>(); }
  static bool Read(Stream from, byte[] into) { int at = 0; while (at < into.Length) { int k = from.Read(into, at, into.Length - at); if (k <= 0) { if (at == 0) return false; throw new Exception("la entrada se ha cortado"); } at += k; } return true; }

  /// `workers`: cuántos grupos a la vez; `waiting`: cuántos fotogramas caben en memoria.
  public static void Run(int w, int h, uint num, uint den, uint quality, int workers, int waiting) {
    W = w; H = h; Num = num; Den = den; Quality = quality; int size = w * h * 3 / 2;
    Stream src = Console.OpenStandardInput(1 << 20), dst = new BufferedStream(Console.OpenStandardOutput(), 1 << 20);
    Ok(MFStartup(0x00020070, 1), "Media Foundation"); using (new Coder()) { }
    dst.Write(new byte[4], 0, 4); dst.Flush();
    BlockingCollection<Group> todo = new BlockingCollection<Group>(), order = new BlockingCollection<Group>(); SemaphoreSlim room = new SemaphoreSlim(waiting); ConcurrentBag<byte[]> spare = new ConcurrentBag<byte[]>(); Exception bad = null; CancellationTokenSource stop = new CancellationTokenSource();
    Action<Action> start = delegate (Action a) { Thread t = new Thread((ThreadStart)delegate { try { a(); } catch (OperationCanceledException) { } catch (Exception e) { bad = bad ?? e; stop.Cancel(); } }); t.IsBackground = true; t.Priority = ThreadPriority.BelowNormal; t.Start(); };
    for (int k = 0; k < workers; k++) start(delegate {
      foreach (Group g in todo.GetConsumingEnumerable(stop.Token)) using (Coder c = new Coder()) {
        Action<byte[]> put = delegate (byte[] d) { g.Packets.Add(d); };
        foreach (byte[] f in g.Frames.GetConsumingEnumerable(stop.Token)) { c.Add(f, 1, size, put); spare.Add(f); room.Release(); }
        c.End(put); g.Packets.CompleteAdding();
      }
    });
    start(delegate {
      Group g = null;
      for (;;) {
        room.Wait(stop.Token); byte[] f; if (!spare.TryTake(out f)) f = new byte[size + 1];
        if (!Read(src, f)) break;
        if (g == null || f[0] == 1) { if (g != null) g.Frames.CompleteAdding(); g = new Group(); order.Add(g); todo.Add(g); }
        g.Frames.Add(f);
      }
      if (g != null) g.Frames.CompleteAdding(); todo.CompleteAdding(); order.CompleteAdding();
    });
    try {
      byte[] word = new byte[4];
      foreach (Group g in order.GetConsumingEnumerable(stop.Token)) foreach (byte[] d in g.Packets.GetConsumingEnumerable(stop.Token)) {
        int n = d.Length; word[0] = (byte)n; word[1] = (byte)(n >> 8); word[2] = (byte)(n >> 16); word[3] = (byte)(n >> 24); dst.Write(word, 0, 4); dst.Write(d, 0, n); dst.Flush();
      }
    } catch (OperationCanceledException) { }
    if (bad != null) throw bad;
  }
}

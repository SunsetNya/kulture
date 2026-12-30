//! Abre la tarjeta gráfica con lo que necesita Kulture, y se aparta de los programas del usuario.

use std::future::Future;
use std::pin::pin;
use std::sync::Arc;
use std::task::{Context, Poll, Wake, Waker};
use wgpu::hal::api::Vulkan;
use wgpu::Features as F;

struct Quiet;
impl Wake for Quiet {
    fn wake(self: Arc<Self>) {}
}
/// Espera a algo que en realidad ya está hecho (abrir la tarjeta, mirar un error): en Vulkan nada de eso tarda.
pub fn now<T: Future>(f: T) -> T::Output {
    let waker: Waker = Arc::new(Quiet).into();
    let mut cx = Context::from_waker(&waker);
    let mut f = pin!(f);
    loop {
        if let Poll::Ready(v) = f.as_mut().poll(&mut cx) {
            return v;
        }
        std::thread::sleep(std::time::Duration::from_micros(200));
    }
}

pub struct Card {
    pub device: wgpu::Device,
    pub queue: wgpu::Queue,
    /// Lo que cuenta de ella a Node, en JSON.
    pub about: String,
}

#[link(name = "gdi32")]
extern "system" {
    fn D3DKMTSetProcessSchedulingPriorityClass(process: *mut core::ffi::c_void, class: u32) -> i32;
}
#[link(name = "kernel32")]
extern "system" {
    fn GetCurrentProcess() -> *mut core::ffi::c_void;
}

/// `gpu_class`: el turno de este proceso en la tarjeta (0 = cuando no haya nadie, 1 = por debajo de lo normal, 2 = normal). `queue_class`: el de la
/// cola de Vulkan (0 = bajo, 1 = normal).
pub fn open(gpu_class: u32, queue_class: u32) -> Result<Card, String> {
    if gpu_class < 2 {
        unsafe { D3DKMTSetProcessSchedulingPriorityClass(GetCurrentProcess(), gpu_class) };
    }
    let mut d = wgpu::InstanceDescriptor::new_without_display_handle();
    d.backends = wgpu::Backends::VULKAN;
    d.flags = wgpu::InstanceFlags::empty();
    let instance = wgpu::Instance::new(d);
    let wish = wgpu::RequestAdapterOptions { power_preference: wgpu::PowerPreference::HighPerformance, ..Default::default() };
    let adapter = now(instance.request_adapter(&wish)).map_err(|e| format!("no hay tarjeta con Vulkan ({e})"))?;
    let info = adapter.get_info();
    if info.device_type == wgpu::DeviceType::Cpu {
        return Err("Vulkan solo da una tarjeta por software".into());
    }
    let has = adapter.features();
    let want = has & (F::EXPERIMENTAL_RAY_QUERY | F::TIMESTAMP_QUERY | F::TIMESTAMP_QUERY_INSIDE_ENCODERS | F::TIMESTAMP_QUERY_INSIDE_PASSES | F::SHADER_F16 | F::SUBGROUP);
    let limits = adapter.limits();
    let hints = wgpu::MemoryHints::Manual { suballocated_device_memory_block_size: (8 << 20)..(64 << 20) };
    let desc = wgpu::DeviceDescriptor {
        label: None,
        required_features: want,
        required_limits: limits.clone(),
        experimental_features: unsafe { wgpu::ExperimentalFeatures::enabled() },
        memory_hints: hints.clone(),
        trace: wgpu::Trace::Off,
    };
    let (device, queue) = if queue_class == 0 { low(&adapter, &desc, &limits, &hints) } else { None }
        .map_or_else(|| now(adapter.request_device(&desc)).map_err(|e| format!("la tarjeta no se deja abrir ({e})")), Ok)?;
    let period = queue.get_timestamp_period();
    let mut features = vec![];
    for (f, name) in [(F::EXPERIMENTAL_RAY_QUERY, "ray-query"), (F::SHADER_F16, "shader-f16"), (F::SUBGROUP, "subgroups")] {
        if want.contains(f) {
            features.push(name);
        }
    }
    // Las marcas de tiempo se leen como nanosegundos: si la tarjeta las da en otra cosa, mejor sin ellas
    if want.contains(F::TIMESTAMP_QUERY | F::TIMESTAMP_QUERY_INSIDE_ENCODERS | F::TIMESTAMP_QUERY_INSIDE_PASSES) && (period - 1.0).abs() < 1e-3 {
        features.push("timestamp-query");
    }
    let features: Vec<String> = features.iter().map(|f| format!("\"{f}\"")).collect();
    let name = info.name.replace(['"', '\\'], "");
    let l = &limits;
    let about = format!(
        "{{\"name\":\"{name}\",\"features\":[{}],\"maxBufferSize\":{},\"maxStorageBufferBindingSize\":{},\"maxStorageBuffersPerShaderStage\":{},\"maxComputeWorkgroupsPerDimension\":{}}}",
        features.join(","), l.max_buffer_size, l.max_storage_buffer_binding_size, l.max_storage_buffers_per_shader_stage, l.max_compute_workgroups_per_dimension
    );
    Ok(Card { device, queue, about })
}

/// La misma tarjeta con una cola de las que ceden el paso. None si no se puede: se abre como siempre.
fn low(adapter: &wgpu::Adapter, desc: &wgpu::DeviceDescriptor, limits: &wgpu::Limits, hints: &wgpu::MemoryHints) -> Option<(wgpu::Device, wgpu::Queue)> {
    use ash::vk;
    let mut prio = vk::DeviceQueueGlobalPriorityCreateInfoKHR::default().global_priority(vk::QueueGlobalPriorityKHR::LOW);
    unsafe {
        let hal = adapter.as_hal::<Vulkan>()?;
        let caps = hal.physical_device_capabilities();
        let ext = [ash::khr::global_priority::NAME, ash::ext::global_priority::NAME].into_iter().find(|n| caps.supports_extension(n))?;
        let at = &mut prio as *mut vk::DeviceQueueGlobalPriorityCreateInfoKHR;
        let open = hal
            .open_with_callback(desc.required_features, limits, hints, Some(Box::new(move |args| {
                args.extensions.push(ext);
                for q in args.queue_create_infos.iter_mut() {
                    q.p_next = at as *const _;
                }
            })))
            .ok()?;
        drop(hal);
        adapter.create_device_from_hal::<Vulkan>(open, desc).ok()
    }
}

/// Cuántos bytes de la memoria de la tarjeta puede coger todavía este proceso sin que Windows eche a nadie (tampoco a él) a la del PC. None: no lo dice.
pub fn free(device: &wgpu::Device) -> Option<u64> {
    use ash::vk;
    unsafe {
        let hal = device.as_hal::<Vulkan>()?;
        let (instance, card) = (hal.shared_instance().raw_instance(), hal.raw_physical_device());
        let known = instance.enumerate_device_extension_properties(card).ok()?;
        if !known.iter().any(|e| e.extension_name_as_c_str() == Ok(ash::ext::memory_budget::NAME)) {
            return None;
        }
        let mut budget = vk::PhysicalDeviceMemoryBudgetPropertiesEXT::default();
        let mut all = vk::PhysicalDeviceMemoryProperties2::default().push_next(&mut budget);
        instance.get_physical_device_memory_properties2(card, &mut all);
        let m = all.memory_properties;
        // La suya de verdad: la mayor de las que están en la tarjeta
        let k = (0..m.memory_heap_count as usize).filter(|&k| m.memory_heaps[k].flags.contains(vk::MemoryHeapFlags::DEVICE_LOCAL)).max_by_key(|&k| m.memory_heaps[k].size)?;
        Some(budget.heap_budget[k].saturating_sub(budget.heap_usage[k]))
    }
}

/// Lo que lleva gastado este proceso: milisegundos de procesador y memoria (la de ahora y el máximo), como trozo de JSON.
pub fn usage() -> String {
    #[repr(C)]
    #[derive(Default)]
    struct Memory {
        size: u32,
        faults: u32,
        peak: usize,
        now: usize,
        rest: [usize; 6],
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetProcessTimes(process: *mut core::ffi::c_void, start: *mut u64, end: *mut u64, kernel: *mut u64, user: *mut u64) -> i32;
        fn K32GetProcessMemoryInfo(process: *mut core::ffi::c_void, out: *mut Memory, size: u32) -> i32;
    }
    let (mut a, mut b, mut k, mut u) = (0u64, 0u64, 0u64, 0u64);
    let mut m = Memory { size: std::mem::size_of::<Memory>() as u32, ..Default::default() };
    unsafe {
        GetProcessTimes(GetCurrentProcess(), &mut a, &mut b, &mut k, &mut u);
        K32GetProcessMemoryInfo(GetCurrentProcess(), &mut m, std::mem::size_of::<Memory>() as u32);
    }
    format!("\"cpuMs\":{},\"rss\":{},\"rssPeak\":{}", (k + u) / 10_000, m.now, m.peak)
}

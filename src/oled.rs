// Isolated Digitone II 1.12 voice page renderer. The only imports into the
// virtual machine are the verified MAIN section and scalar view descriptors.
// No operating system, peripheral model, device access or host calls.
use coldfire::{Bus, BusError, Cpu};
use std::cell::RefCell;

const ROM: u32 = 0x40000400;
const SOUND: u32 = 0x4210d0c0;
const VIEW: u32 = 0x447bfa00;
const CANVAS: u32 = 0x47c00000;
const STACK: u32 = 0x47fdf000;
const RETURN: u32 = 0x47ff0000;
const DRAW: u32 = 0x40018118;
const FEEDBACK: u32 = 0x40210aea;

// The upper 16 bits select a 64 KiB page. Allocate only the main image
// and the few regions used by the view and its inputs.
struct Memory {
    map: Box<[usize]>,
    data: Box<[u8]>,
    undo: Vec<(usize, u8)>,
}

impl Memory {
    fn new() -> Self {
        let mut map = vec![0; 1 << 16];
        let mut count = 1;
        let ram = [
            0x4210, 0x4211, 0x4243, 0x4450, 0x445a, 0x445e, 0x4464, 0x4465, 0x4466, 0x446c, 0x4471,
            0x4476, 0x447b, 0x447e, 0x447f, 0x4480, 0x4664, 0x47c0, 0x47fd,
        ];
        for page in (0x4000..0x4031).chain(ram) {
            map[page] = count << 16;
            count += 1;
        }
        Self {
            map: map.into_boxed_slice(),
            data: vec![0; count << 16].into_boxed_slice(),
            undo: Vec::with_capacity(1024),
        }
    }

    #[inline(always)]
    fn index(&self, a: u32) -> usize {
        let base = self.map[(a >> 16) as usize];
        assert_ne!(base, 0, "unmapped display read");
        base | (a & 65535) as usize
    }
    fn ptr(&mut self, a: u32) -> *mut u8 {
        let start = self.index(a);
        self.data[start..].as_mut_ptr()
    }
    #[inline(always)]
    fn write(&mut self, addr: u32, bytes: &[u8]) {
        let at = self.index(addr);
        if addr < CANVAS {
            // The stock view updates a small amount of transient GUI state.
            // Roll it back so every capture starts on the same idle page.
            assert!(
                addr >= 0x40320000
                    || addr == FEEDBACK
                    || (0x4029f0d0..0x4029f100).contains(&addr)
                    || (0x402f7400..0x402f7600).contains(&addr)
            );
            for j in at..at + bytes.len() {
                self.undo.push((j, self.data[j]));
            }
        }
        self.data[at..at + bytes.len()].copy_from_slice(bytes);
    }
}

impl Bus for Memory {
    #[inline(always)]
    fn read8(&mut self, a: u32) -> Result<u8, BusError> {
        Ok(self.data[self.index(a)])
    }
    #[inline(always)]
    fn read16(&mut self, a: u32) -> Result<u16, BusError> {
        let i = self.index(a);
        Ok(u16::from_be_bytes(self.data[i..i + 2].try_into().unwrap()))
    }
    #[inline(always)]
    fn read32(&mut self, a: u32) -> Result<u32, BusError> {
        let i = self.index(a);
        Ok(u32::from_be_bytes(self.data[i..i + 4].try_into().unwrap()))
    }
    #[inline(always)]
    fn write8(&mut self, a: u32, v: u8) -> Result<(), BusError> {
        self.write(a, &[v]);
        Ok(())
    }
    #[inline(always)]
    fn write16(&mut self, a: u32, v: u16) -> Result<(), BusError> {
        self.write(a, &v.to_be_bytes());
        Ok(())
    }
    #[inline(always)]
    fn write32(&mut self, a: u32, v: u32) -> Result<(), BusError> {
        self.write(a, &v.to_be_bytes());
        Ok(())
    }
}

struct Screen {
    mem: Memory,
    cpu: Cpu,
}

impl Screen {
    fn new() -> Self {
        let mut mem = Memory::new();
        for (i, x) in [0, 128, 64, 2, CANVAS + 32].iter().enumerate() {
            mem.write(CANVAS + 4 * i as u32, &x.to_be_bytes());
        }
        Self {
            mem,
            cpu: Cpu::new(),
        }
    }

    fn draw(&mut self, machine: u8, page: u32, digit: u8) -> *mut u8 {
        assert!(machine < 4 && page < 4);
        let m = &mut self.mem;
        let pixels = m.index(CANVAS + 32);
        m.data[pixels..pixels + 1024].fill(0);
        m.write(SOUND + 0xde, &[machine]);
        m.write(VIEW + 0x90, &page.to_be_bytes());
        // Use a temporary one-character caption to sample the wide face.
        if digit < 10 {
            m.write(FEEDBACK, &[b'0' + digit, 0]);
        }
        for (i, x) in [RETURN, VIEW, CANVAS].iter().enumerate() {
            m.write(STACK + 4 * i as u32, &x.to_be_bytes());
        }
        let c = &mut self.cpu;
        c.sr = 0x2700;
        c.a = [0; 8];
        c.d = [0; 8];
        c.a[7] = STACK;
        c.pc = DRAW;
        let limit = c.icount + 250_000;
        while c.pc != RETURN {
            assert!((ROM..ROM + 3196288).contains(&c.pc) && c.icount < limit);
            assert!(c.step_inline(m).is_ok() && c.last_exception.is_none());
        }
        for (i, value) in m.undo.drain(..).rev() {
            m.data[i] = value;
        }
        m.ptr(CANVAS + 32)
    }
}

thread_local! { static PANEL: RefCell<Screen> = RefCell::new(Screen::new()); }

#[unsafe(no_mangle)]
pub extern "C" fn program() -> *mut u8 {
    PANEL.with_borrow_mut(|p| p.mem.ptr(ROM))
}

#[unsafe(no_mangle)]
pub extern "C" fn parameters() -> *mut u8 {
    PANEL.with_borrow_mut(|p| p.mem.ptr(SOUND + 0x14 + 25 * 2))
}

#[unsafe(no_mangle)]
pub extern "C" fn field(at: u32, value: u32) {
    PANEL.with_borrow_mut(|p| {
        assert!(at >= 0x42000000 && at.is_multiple_of(4));
        let i = p.mem.index(at);
        p.mem.data[i..i + 4].copy_from_slice(&value.to_be_bytes());
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn draw(machine: u8, page: u32, digit: u8) -> *mut u8 {
    PANEL.with_borrow_mut(|p| p.draw(machine, page, digit))
}

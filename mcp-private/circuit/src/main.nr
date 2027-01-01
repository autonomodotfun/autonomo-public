// "I hold the key of one of the wallets in today's list of holders, and I have calls left this week", without saying which
// wallet, which tier, or how many calls were already made.
//
// Public: the list (its root), the week, the question, and one tag per call spent. A tag is a hash of the wallet's key, the
// week and the call's number. The same call always gives the same tag, so it can't be spent twice; without the key, nobody
// can tell whose tag it is, or that two tags belong together.
use bignum::{BigNum, Secp256k1_Fr};
use noir_bigcurve::{BigCurve, curves::secp256k1::{Secp256k1, Secp256k1Scalar}};
use poseidon::poseidon::bn254::{hash_2, hash_5};

/// The list holds up to 65,536 wallets. Always this depth, so all proofs look the same.
global DEPTH: u32 = 16;
/// The most calls one question can count for.
global MOST: u32 = 5;

fn main(
    // Private: never leaves the holder's computer.
    key: [u128; 3], // the wallet's private key, in 120-bit limbs, lowest first
    calls: u32, // the calls a week its tier gives
    numbers: [u32; MOST], // which of those calls this spends
    path: [Field; DEPTH],
    right: [bool; DEPTH], // whether the wallet's side is the right one, at each level
    // Public.
    root: pub Field,
    week: pub Field,
    question: pub Field,
    count: pub u32, // how many calls the question counts for
) -> pub [Field; MOST] {
    let secret = Secp256k1_Fr::from_limbs(key);
    secret.validate_in_range();
    // One key, written one way. Otherwise the same wallet would have several sets of tags.
    secret.validate_in_field();

    let point = Secp256k1::one().mul(Secp256k1Scalar::from_bignum(secret));
    point.x().validate_in_field();
    point.y().validate_in_field();
    let x: [u8; 32] = point.x().to_be_bytes();
    let y: [u8; 32] = point.y().to_be_bytes();
    let mut both = [0; 64];
    for i in 0..32 {
        both[i] = x[i];
        both[32 + i] = y[i];
    }
    let hashed = keccak256::keccak256(both, 64);
    let mut wallet: Field = 0;
    for i in 12..32 {
        wallet = wallet * 256 + hashed[i] as Field;
    }

    let mut node = hash_2([wallet, calls as Field]);
    for i in 0..DEPTH {
        let (l, r) = if right[i] { (path[i], node) } else { (node, path[i]) };
        node = hash_2([l, r]);
    }
    assert(node == root, "this wallet isn't in the list with that many calls");

    assert((count >= 1) & (count <= MOST));
    let mut tags = [0; MOST];
    for i in 0..MOST {
        if i < count {
            assert(numbers[i] < calls, "no such call this week");
            tags[i] = hash_5([key[0] as Field, key[1] as Field, key[2] as Field, week, numbers[i] as Field]);
        }
    }
    // Ties the proof to its question: nobody who sees it can use it for another one.
    let _ = question * question;
    tags
}
